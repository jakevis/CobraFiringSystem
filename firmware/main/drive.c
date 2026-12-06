/*
 * Drive mode. See drive.h and firmware/README.md, "Drive mode".
 *
 *   CSV store   the last STORE_SIZE bytes of an OTA app slot: a 4 KB header
 *               sector (magic, length, CRC-32, sequence number), then the CSV.
 *               Uploads go to the slot that is not running, and only if the
 *               image in it (the rollback image) ends before the store. Reads
 *               take the valid copy with the highest sequence number from
 *               either slot, so a stored CSV survives an OTA update as long as
 *               the new image does not reach into the store.
 *   arm record  NVS "drive"/"arm": the options of the next drive session.
 *               Taken and erased at boot before drive mode starts (one-shot).
 *   last record NVS "drive"/"last": what the host did in the last drive
 *               session (or why an arm record was not used). Written when the
 *               session starts, at each milestone (first bus reset, enumerated,
 *               first read, first file sector read, file read completely),
 *               every 2 s while it changes (each only once the bus has been
 *               quiet for 500 ms: a flash write stalls USB), and when
 *               drive mode ends. A record left at "running" means the session
 *               never ended cleanly (power lost: e.g. the remote stopped
 *               powering the bridge).
 *   USB         TinyUSB device, one mass-storage LUN serving vdisk.c's sectors.
 *               Host writes go to a small RAM overlay (so a host that writes
 *               metadata reads it back consistently) and are lost at the end.
 */
#include "drive.h"

#include <inttypes.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "bridge_state.h"
#include "drive_logic.h"
#include "library_logic.h"   /* STORE_CSV_AREA: the OTA path checks images against it */
#include "esp_image_format.h"
#include "esp_log.h"
#include "esp_mac.h"
#include "esp_ota_ops.h"
#include "esp_partition.h"
#include "esp_private/usb_phy.h"
#include "esp_system.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "hal/wdt_hal.h"
#include "nvs.h"
#include "ota.h"
#include "status_led.h"
#include "tusb.h"
#include "device/dcd.h"   /* DCD_EVENT_..., for tud_event_hook_cb */
#include "esp_timer.h"
#include "usb_bridge.h"   /* usb_bridge_shutdown() before restarting into drive mode; sends nothing */
#include "control_slot.h" /* ?reboot_remote=1: 0x24 through the USB task, then restart at once */
#include "vdisk.h"
#include "web.h"

static const char *TAG = "drive";

#define STORE_SIZE      STORE_CSV_AREA
#define STORE_HDR       4096u
#define CSV_MAX         (STORE_SIZE - STORE_HDR)
#define STORE_MAGIC     0x31565343u          /* "CSV1" */
#define CHUNK           4096u
#define OVERLAY_MAX     128u                 /* host-written sectors kept (64 KB) */
#define PERSIST_EVERY_MS 2000u
/* A flash write stalls the CPU (cache off) for tens of ms, during which TinyUSB cannot answer the host:
   one during enumeration made the host give up. So the record is written only when the bus has been
   quiet this long, and never between USB start and the first quiet spell. */
#define PERSIST_QUIET_MS 500u
#define LOOP_MS         100u
#define USB_VID         0x303A               /* Espressif; PID as esp_tinyusb's default for MSC alone */
#define USB_PID         0x4002
#define NVS_NS          "drive"

/* ------------------------------------------------------------- CSV store */

typedef struct {
    uint32_t magic, len, crc, seq, hdr_crc;
} store_hdr_t;

typedef struct {
    const esp_partition_t *part;
    uint32_t off;          /* store offset in the partition */
    store_hdr_t h;
} csv_loc_t;

static atomic_bool s_store_busy;

static uint32_t hdr_crc(const store_hdr_t *h)
{
    return drive_crc32(0, (const uint8_t *)h, offsetof(store_hdr_t, hdr_crc));
}

/* Valid header and data CRC in this slot? */
static bool store_read(const esp_partition_t *p, csv_loc_t *out)
{
    if (!p || p->size < STORE_SIZE * 2) return false;
    csv_loc_t l = { .part = p, .off = (uint32_t)p->size - STORE_SIZE };
    if (esp_partition_read(p, l.off, &l.h, sizeof(l.h)) != ESP_OK) return false;
    if (l.h.magic != STORE_MAGIC || l.h.hdr_crc != hdr_crc(&l.h) || l.h.len > CSV_MAX) return false;
    uint8_t *buf = malloc(1024);
    if (!buf) return false;
    uint32_t crc = 0;
    bool ok = true;
    for (uint32_t done = 0; done < l.h.len && ok;) {
        uint32_t n = l.h.len - done < 1024 ? l.h.len - done : 1024;
        ok = esp_partition_read(p, l.off + STORE_HDR + done, buf, n) == ESP_OK;
        crc = drive_crc32(crc, buf, n);
        done += n;
    }
    free(buf);
    if (!ok || crc != l.h.crc) return false;
    *out = l;
    return true;
}

/* The stored CSV: the valid copy with the highest sequence number in either app slot. */
static bool store_find(csv_loc_t *out)
{
    csv_loc_t best = { 0 }, l;
    bool found = false;
    const esp_partition_t *slots[2] = {
        esp_partition_find_first(ESP_PARTITION_TYPE_APP, ESP_PARTITION_SUBTYPE_APP_OTA_0, NULL),
        esp_partition_find_first(ESP_PARTITION_TYPE_APP, ESP_PARTITION_SUBTYPE_APP_OTA_1, NULL),
    };
    for (int i = 0; i < 2; i++) {
        if (store_read(slots[i], &l) && (!found || l.h.seq > best.h.seq)) {
            best = l;
            found = true;
        }
    }
    if (found) *out = best;
    return found;
}

/* Length of the valid app image in p, 0 if there is none. */
static uint32_t image_len(const esp_partition_t *p)
{
    esp_partition_pos_t pos = { .offset = p->address, .size = p->size };
    esp_image_metadata_t md;
    if (esp_image_verify(ESP_IMAGE_VERIFY_SILENT, &pos, &md) != ESP_OK) return 0;
    return md.image_len;
}

/* ---------------------------------------------------------------- NVS */

typedef struct {
    drive_cfg_t cfg;
    uint32_t csv_seq, csv_crc;   /* the CSV stored when it was armed (informational) */
} arm_t;

static esp_err_t nvs_put(const char *key, const void *v, size_t n)
{
    nvs_handle_t h;
    esp_err_t err = nvs_open(NVS_NS, NVS_READWRITE, &h);
    if (err != ESP_OK) return err;
    err = nvs_set_blob(h, key, v, n);
    if (err == ESP_OK) err = nvs_commit(h);
    nvs_close(h);
    return err;
}

static bool nvs_get(const char *key, void *v, size_t n)
{
    nvs_handle_t h;
    if (nvs_open(NVS_NS, NVS_READONLY, &h) != ESP_OK) return false;
    size_t got = n;
    esp_err_t err = nvs_get_blob(h, key, v, &got);
    nvs_close(h);
    return err == ESP_OK && got == n;
}

static esp_err_t nvs_del(const char *key)
{
    nvs_handle_t h;
    esp_err_t err = nvs_open(NVS_NS, NVS_READWRITE, &h);
    if (err != ESP_OK) return err;
    err = nvs_erase_key(h, key);
    if (err == ESP_ERR_NVS_NOT_FOUND) err = ESP_OK;
    if (err == ESP_OK) err = nvs_commit(h);
    nvs_close(h);
    return err;
}

static bool armed(arm_t *a)
{
    arm_t tmp;
    return nvs_get("arm", a ? a : &tmp, sizeof(arm_t));
}

static uint32_t next_session(void)
{
    nvs_handle_t h;
    uint32_t n = 0;
    if (nvs_open(NVS_NS, NVS_READWRITE, &h) != ESP_OK) return 0;
    nvs_get_u32(h, "sessions", &n);
    n++;
    nvs_set_u32(h, "sessions", n);
    nvs_commit(h);
    nvs_close(h);
    return n;
}

static const char *reset_word(void)
{
    switch (esp_reset_reason()) {
    case ESP_RST_POWERON:  return "power_on";
    case ESP_RST_EXT:      return "ext_pin";
    case ESP_RST_SW:       return "software";
    case ESP_RST_PANIC:    return "panic";
    case ESP_RST_INT_WDT:  return "int_wdt";
    case ESP_RST_TASK_WDT: return "task_wdt";
    case ESP_RST_WDT:      return "wdt";
    case ESP_RST_DEEPSLEEP: return "deep_sleep";
    case ESP_RST_BROWNOUT: return "brownout";
    case ESP_RST_USB:      return "usb";
    default:               return "other";
    }
}

/* ------------------------------------------------------- drive session */

static bool s_active;                /* this boot is a drive-mode boot */
static drive_cfg_t s_cfg;
static csv_loc_t s_loc;
static vdisk_t s_disk;
static portMUX_TYPE s_mux = portMUX_INITIALIZER_UNLOCKED;
static drive_stats_t s_st;           /* under s_mux */
static bool s_ejected;               /* host sent START STOP UNIT eject */
static uint8_t s_seen[CSV_MAX / VDISK_SECTOR / 8 + 1];   /* file sectors read at least once */
static uint32_t s_start_ms;
static const char *volatile s_exit_req;   /* set by POST /api/drive/stop */
static atomic_bool s_leaving;

typedef struct {
    uint32_t lba;
    uint8_t data[VDISK_SECTOR];
} ov_t;
static ov_t *s_ov[OVERLAY_MAX];      /* TinyUSB task only */
static uint32_t s_ov_n;

static void stats_copy(drive_stats_t *out)
{
    taskENTER_CRITICAL(&s_mux);
    *out = s_st;
    taskEXIT_CRITICAL(&s_mux);
}

/* Record a session that never started: why the arm record was not used. */
static void record_skip(const char *why, const drive_cfg_t *cfg)
{
    ESP_LOGE(TAG, "drive mode armed but not started: %s", why);
    drive_stats_t st;
    memset(&st, 0, sizeof(st));
    st.version = DRIVE_STATS_VERSION;
    st.session = next_session();
    snprintf(st.reset, sizeof(st.reset), "%s", reset_word());
    snprintf(st.exit, sizeof(st.exit), "skipped: %s", why);
    st.written_ms = bridge_now_ms();
    if (cfg) st.cfg = *cfg;
    nvs_put("last", &st, sizeof(st));
}

/* The FAT volume serial: from the MAC and the file's CRC, so it changes when the file does. */
static uint32_t volume_id(const csv_loc_t *loc)
{
    uint8_t mac[6] = { 0 };
    esp_efuse_mac_get_default(mac);
    return ((uint32_t)mac[2] << 24 | (uint32_t)mac[3] << 16 | (uint32_t)mac[4] << 8 | mac[5]) ^ loc->h.crc;
}

bool drive_boot_take(void)
{
    nvs_handle_t h;
    if (nvs_open(NVS_NS, NVS_READWRITE, &h) != ESP_OK) return false;
    arm_t a;
    size_t n = sizeof(a);
    esp_err_t get = nvs_get_blob(h, "arm", &a, &n);
    if (get == ESP_ERR_NVS_NOT_FOUND) {
        nvs_close(h);
        return false;
    }
    /* One-shot: erase and commit BEFORE drive mode is entered; if that fails, do not enter it. */
    esp_err_t e1 = nvs_erase_key(h, "arm");
    esp_err_t e2 = nvs_commit(h);
    size_t n2 = sizeof(a);
    arm_t again;
    esp_err_t gone = nvs_get_blob(h, "arm", &again, &n2);
    nvs_close(h);
    if (e1 != ESP_OK || e2 != ESP_OK || gone != ESP_ERR_NVS_NOT_FOUND) {
        ESP_LOGE(TAG, "could not clear the drive-mode arm record (%s / %s): staying the normal bridge",
                 esp_err_to_name(e1), esp_err_to_name(e2));
        return false;
    }
    if (get != ESP_OK || n != sizeof(a) || a.cfg.version != DRIVE_CFG_VERSION) {
        record_skip("arm record unreadable or from another firmware", NULL);
        return false;
    }
    const esp_partition_t *run = esp_ota_get_running_partition();
    esp_ota_img_states_t st;
    if (esp_ota_get_state_partition(run, &st) == ESP_OK && st == ESP_OTA_IMG_PENDING_VERIFY) {
        record_skip("running image not verified yet", &a.cfg);
        return false;
    }
    if (!store_find(&s_loc)) {
        record_skip("no valid CSV stored", &a.cfg);
        return false;
    }
    vdisk_opts_t o;
    drive_cfg_vdisk(&a.cfg, s_loc.h.len, volume_id(&s_loc), &o);
    const char *err = vdisk_setup(&s_disk, &o);
    if (err) {
        record_skip(err, &a.cfg);
        return false;
    }
    s_cfg = a.cfg;
    s_active = true;
    ESP_LOGW(TAG, "DRIVE MODE: %s, %" PRIu32 " MB, cobra.csv %" PRIu32 " bytes (seq %" PRIu32 " in %s), timeout %" PRIu32 " s",
             drive_layout_word(&s_cfg), s_cfg.size_mb, s_loc.h.len, s_loc.h.seq, s_loc.part->label, s_cfg.timeout_s);
    return true;
}

static void persist(void)
{
    drive_stats_t st;
    taskENTER_CRITICAL(&s_mux);
    s_st.written_ms = bridge_now_ms();
    st = s_st;
    taskEXIT_CRITICAL(&s_mux);
    esp_err_t err = nvs_put("last", &st, sizeof(st));
    if (err != ESP_OK) ESP_LOGW(TAG, "saving the session record: %s", esp_err_to_name(err));
}

/* --------------------------------------------------------- USB device */

#define LINE_CAP 2048   /* GET /api/drive: the longest line (drive_session) is about 1.6 KB */

static usb_phy_handle_t s_phy;
static volatile uint32_t s_usb_loops;   /* TinyUSB task loop passes (diagnostic) */
static char s_serial[13];

static const tusb_desc_device_t DEV_DESC = {
    .bLength = sizeof(tusb_desc_device_t),
    .bDescriptorType = TUSB_DESC_DEVICE,
    .bcdUSB = 0x0200,
    .bDeviceClass = 0,
    .bDeviceSubClass = 0,
    .bDeviceProtocol = 0,
    .bMaxPacketSize0 = CFG_TUD_ENDPOINT0_SIZE,
    .idVendor = USB_VID,
    .idProduct = USB_PID,
    .bcdDevice = 0x0100,
    .iManufacturer = 1,
    .iProduct = 2,
    .iSerialNumber = 3,
    .bNumConfigurations = 1,
};

#define CFG_TOTAL_LEN (TUD_CONFIG_DESC_LEN + TUD_MSC_DESC_LEN)
static const uint8_t CFG_DESC[] = {
    TUD_CONFIG_DESCRIPTOR(1, 1, 0, CFG_TOTAL_LEN, 0, 100),
    TUD_MSC_DESCRIPTOR(0, 0, 0x01, 0x81, 64),
};

uint8_t const *tud_descriptor_device_cb(void)
{
    __atomic_fetch_add(&s_st.desc_device, 1u, __ATOMIC_RELAXED);
    return (uint8_t const *)&DEV_DESC;
}

uint8_t const *tud_descriptor_configuration_cb(uint8_t index)
{
    (void)index;
    __atomic_fetch_add(&s_st.desc_config, 1u, __ATOMIC_RELAXED);
    return CFG_DESC;
}

uint16_t const *tud_descriptor_string_cb(uint8_t index, uint16_t langid)
{
    (void)langid;
    __atomic_fetch_add(&s_st.desc_string, 1u, __ATOMIC_RELAXED);
    static uint16_t buf[32];
    const char *s;
    switch (index) {
    case 0:
        buf[0] = (uint16_t)((TUSB_DESC_STRING << 8) | 4);
        buf[1] = 0x0409;
        return buf;
    case 1: s = "Generic"; break;
    case 2: s = "USB Flash Disk"; break;
    case 3: s = s_serial; break;
    default: return NULL;
    }
    size_t n = strlen(s);
    if (n > 31) n = 31;
    for (size_t i = 0; i < n; i++) buf[1 + i] = (uint8_t)s[i];
    buf[0] = (uint16_t)((TUSB_DESC_STRING << 8) | (2 * n + 2));
    return buf;
}

/* Every device event, some from the USB interrupt: count bus resets and SETUP packets. */
static volatile uint32_t s_last_bus_ms;   /* any bus reset, SETUP or finished transfer */

void tud_event_hook_cb(uint8_t rhport, uint32_t eventid, bool in_isr)
{
    (void)rhport;
    (void)in_isr;
    if (eventid == DCD_EVENT_BUS_RESET || eventid == DCD_EVENT_SETUP_RECEIVED || eventid == DCD_EVENT_XFER_COMPLETE) {
        uint32_t now = (uint32_t)(esp_timer_get_time() / 1000);
        s_last_bus_ms = now ? now : 1;
    }
    if (eventid == DCD_EVENT_BUS_RESET) {
        if (__atomic_fetch_add(&s_st.bus_resets, 1u, __ATOMIC_RELAXED) == 0) {
            uint32_t now = (uint32_t)(esp_timer_get_time() / 1000);
            s_st.first_bus_reset_ms = now ? now : 1;
        }
    } else if (eventid == DCD_EVENT_SETUP_RECEIVED) {
        __atomic_fetch_add(&s_st.setups, 1u, __ATOMIC_RELAXED);
        uint32_t now = (uint32_t)(esp_timer_get_time() / 1000);
        s_st.last_setup_ms = now ? now : 1;
    }
}

void tud_mount_cb(void)
{
    uint32_t now = bridge_now_ms();
    taskENTER_CRITICAL(&s_mux);
    s_st.mounts++;
    s_st.mounted = 1;
    s_st.suspended = 0;
    if (!s_st.first_mount_ms) s_st.first_mount_ms = now ? now : 1;
    taskEXIT_CRITICAL(&s_mux);
}

void tud_umount_cb(void)
{
    taskENTER_CRITICAL(&s_mux);
    s_st.umounts++;
    s_st.mounted = 0;
    taskEXIT_CRITICAL(&s_mux);
}

void tud_suspend_cb(bool remote_wakeup_en)
{
    (void)remote_wakeup_en;
    taskENTER_CRITICAL(&s_mux);
    s_st.suspends++;
    s_st.suspended = 1;
    taskEXIT_CRITICAL(&s_mux);
}

void tud_resume_cb(void)
{
    taskENTER_CRITICAL(&s_mux);
    s_st.resumes++;
    s_st.suspended = 0;
    taskEXIT_CRITICAL(&s_mux);
}

static void pad(uint8_t *dst, const char *s, size_t n)
{
    size_t k = strlen(s);
    memset(dst, ' ', n);
    memcpy(dst, s, k < n ? k : n);
}

void tud_msc_inquiry_cb(uint8_t lun, uint8_t vendor_id[8], uint8_t product_id[16], uint8_t product_rev[4])
{
    (void)lun;
    pad(vendor_id, "Generic", 8);
    pad(product_id, "Flash Disk", 16);
    pad(product_rev, "1.00", 4);
    taskENTER_CRITICAL(&s_mux);
    s_st.inquiries++;
    taskEXIT_CRITICAL(&s_mux);
}

bool tud_msc_test_unit_ready_cb(uint8_t lun)
{
    (void)lun;
    taskENTER_CRITICAL(&s_mux);
    s_st.tur++;
    bool ej = s_ejected;
    taskEXIT_CRITICAL(&s_mux);
    if (ej) {
        tud_msc_set_sense(lun, SCSI_SENSE_NOT_READY, 0x3A, 0x00);   /* medium not present */
        return false;
    }
    return true;
}

void tud_msc_capacity_cb(uint8_t lun, uint32_t *block_count, uint16_t *block_size)
{
    (void)lun;
    *block_count = s_disk.disk_sectors;
    *block_size = VDISK_SECTOR;
    taskENTER_CRITICAL(&s_mux);
    s_st.capacity++;
    taskEXIT_CRITICAL(&s_mux);
}

bool tud_msc_start_stop_cb(uint8_t lun, uint8_t power_condition, bool start, bool load_eject)
{
    (void)lun;
    (void)power_condition;
    if (load_eject) {
        taskENTER_CRITICAL(&s_mux);
        if (!start) {
            s_ejected = true;
            s_st.ejects++;
        } else {
            s_ejected = false;
        }
        taskEXIT_CRITICAL(&s_mux);
    }
    return true;
}

bool tud_msc_is_writable_cb(uint8_t lun)
{
    (void)lun;
    return !s_cfg.readonly;
}

/* vdisk read function: ctx is the csv_loc_t, NULL for the drive-mode file (s_loc). */
static bool rd_flash(void *ctx, uint32_t off, uint8_t *dst, uint32_t len)
{
    const csv_loc_t *loc = ctx ? (const csv_loc_t *)ctx : &s_loc;
    return esp_partition_read(loc->part, loc->off + STORE_HDR + off, dst, len) == ESP_OK;
}

static ov_t *overlay_find(uint32_t lba)
{
    for (uint32_t i = 0; i < s_ov_n; i++)
        if (s_ov[i]->lba == lba) return s_ov[i];
    return NULL;
}

/* One sector into out; counts it. TinyUSB task only. */
static bool read_sector(uint32_t lba, uint8_t *out)
{
    uint32_t fs = 0;
    vdisk_area_t a = vdisk_area(&s_disk, lba, &fs);
    bool ok = true;
    ov_t *ov = overlay_find(lba);
    if (ov) memcpy(out, ov->data, VDISK_SECTOR);
    else vdisk_read(&s_disk, lba, out, rd_flash, NULL, &ok);
    uint32_t now = bridge_now_ms();
    now = now ? now : 1;
    taskENTER_CRITICAL(&s_mux);
    s_st.read_sectors++;
    s_st.last_activity_ms = now;
    if (!s_st.first_read_ms) s_st.first_read_ms = now;
    switch (a) {
    case VDISK_AREA_MBR:    s_st.mbr_reads++; break;
    case VDISK_AREA_BOOT:   s_st.boot_reads++; break;
    case VDISK_AREA_FAT:    s_st.fat_reads++; break;
    case VDISK_AREA_DIR:    s_st.dir_reads++; break;
    case VDISK_AREA_UNUSED: s_st.unused_reads++; break;
    case VDISK_AREA_FILE:
        s_st.file_reads++;
        if (!s_st.first_file_read_ms) s_st.first_file_read_ms = now;
        if (fs < sizeof(s_seen) * 8 && !(s_seen[fs / 8] & (1u << (fs % 8)))) {
            s_seen[fs / 8] |= (uint8_t)(1u << (fs % 8));
            s_st.file_sectors_read++;
            if (s_st.file_sectors_read >= s_st.file_sectors && !s_st.file_done_ms) s_st.file_done_ms = now;
        }
        break;
    }
    taskEXIT_CRITICAL(&s_mux);
    return ok;
}

int32_t tud_msc_read10_cb(uint8_t lun, uint32_t lba, uint32_t offset, void *buffer, uint32_t bufsize)
{
    static uint8_t sec[VDISK_SECTOR];
    uint8_t *out = buffer;
    uint32_t done = 0;
    while (done < bufsize) {
        uint32_t pos = offset + done;
        uint32_t l = lba + pos / VDISK_SECTOR, in = pos % VDISK_SECTOR;
        if (l >= s_disk.disk_sectors) {
            tud_msc_set_sense(lun, SCSI_SENSE_ILLEGAL_REQUEST, 0x21, 0x00);   /* LBA out of range */
            return -1;
        }
        uint32_t n = VDISK_SECTOR - in < bufsize - done ? VDISK_SECTOR - in : bufsize - done;
        if (in == 0 && n == VDISK_SECTOR) {
            if (!read_sector(l, out + done)) goto fail;
        } else {
            if (!read_sector(l, sec)) goto fail;
            memcpy(out + done, sec + in, n);
        }
        done += n;
    }
    return (int32_t)bufsize;
fail:
    tud_msc_set_sense(lun, SCSI_SENSE_MEDIUM_ERROR, 0x11, 0x00);          /* unrecovered read error */
    return -1;
}

void tud_msc_read10_complete_cb(uint8_t lun)
{
    (void)lun;
    taskENTER_CRITICAL(&s_mux);
    s_st.reads++;
    taskEXIT_CRITICAL(&s_mux);
}

int32_t tud_msc_write10_cb(uint8_t lun, uint32_t lba, uint32_t offset, uint8_t *buffer, uint32_t bufsize)
{
    static uint8_t sec[VDISK_SECTOR];
    uint32_t done = 0, sectors = 0, dropped = 0;
    while (done < bufsize) {
        uint32_t pos = offset + done;
        uint32_t l = lba + pos / VDISK_SECTOR, in = pos % VDISK_SECTOR;
        if (l >= s_disk.disk_sectors) {
            tud_msc_set_sense(lun, SCSI_SENSE_ILLEGAL_REQUEST, 0x21, 0x00);
            return -1;
        }
        uint32_t n = VDISK_SECTOR - in < bufsize - done ? VDISK_SECTOR - in : bufsize - done;
        ov_t *ov = overlay_find(l);
        if (!ov && s_ov_n < OVERLAY_MAX && (ov = malloc(sizeof(ov_t))) != NULL) {
            ov->lba = l;
            if (in || n < VDISK_SECTOR) {   /* partial sector: start from what reads there now */
                bool ok;
                vdisk_read(&s_disk, l, sec, rd_flash, NULL, &ok);
                memcpy(ov->data, sec, VDISK_SECTOR);
            }
            s_ov[s_ov_n++] = ov;
        }
        if (ov) memcpy(ov->data + in, buffer + done, n);
        else dropped++;
        sectors++;
        done += n;
    }
    uint32_t now = bridge_now_ms();
    taskENTER_CRITICAL(&s_mux);
    s_st.write_sectors += sectors;
    s_st.writes_dropped += dropped;
    s_st.last_activity_ms = now ? now : 1;
    taskEXIT_CRITICAL(&s_mux);
    return (int32_t)bufsize;
}

void tud_msc_write10_complete_cb(uint8_t lun)
{
    (void)lun;
    taskENTER_CRITICAL(&s_mux);
    s_st.writes++;
    taskEXIT_CRITICAL(&s_mux);
}

int32_t tud_msc_scsi_cb(uint8_t lun, uint8_t const scsi_cmd[16], void *buffer, uint16_t bufsize)
{
    uint8_t *b = buffer;
    switch (scsi_cmd[0]) {
    case 0x35:   /* SYNCHRONIZE CACHE (10) */
    case 0x2F:   /* VERIFY (10) */
        return 0;
    case 0x5A: { /* MODE SENSE (10): header only, write-protect bit */
        uint8_t r[8] = { 0, 6, 0, (uint8_t)(s_cfg.readonly ? 0x80 : 0x00), 0, 0, 0, 0 };
        uint16_t n = bufsize < sizeof(r) ? bufsize : (uint16_t)sizeof(r);
        memcpy(b, r, n);
        return n;
    }
    default:
        taskENTER_CRITICAL(&s_mux);
        s_st.unsupported++;
        s_st.last_unsupported_op = scsi_cmd[0];
        taskEXIT_CRITICAL(&s_mux);
        tud_msc_set_sense(lun, SCSI_SENSE_ILLEGAL_REQUEST, 0x20, 0x00);   /* invalid command operation code */
        return -1;
    }
}

static void tusb_task(void *arg)
{
    (void)arg;
    const tusb_rhport_init_t init = { .role = TUSB_ROLE_DEVICE, .speed = TUSB_SPEED_FULL };
    if (!tusb_rhport_init(0, &init)) {
        ESP_LOGE(TAG, "TinyUSB init failed");
        vTaskDelete(NULL);
        return;
    }
    uint32_t now = bridge_now_ms();
    taskENTER_CRITICAL(&s_mux);
    s_st.usb_up_ms = now ? now : 1;
    taskEXIT_CRITICAL(&s_mux);
    ESP_LOGI(TAG, "USB drive up (%04X:%04X), %" PRIu32 " sectors", USB_VID, USB_PID, s_disk.disk_sectors);
    for (;;) {
        tud_task_ext(100, false);   /* returns after 100 ms without events: the loop count shows the task is alive */
        s_usb_loops++;
    }
}

static void usb_start(void)
{
    uint8_t mac[6] = { 0 };
    esp_efuse_mac_get_default(mac);
    snprintf(s_serial, sizeof(s_serial), "%02X%02X%02X%02X%02X%02X", mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
    const usb_phy_config_t phy = {
        .controller = USB_PHY_CTRL_OTG,
        .target = USB_PHY_TARGET_INT,
        .otg_mode = USB_OTG_MODE_DEVICE,
        .otg_speed = USB_PHY_SPEED_FULL,
    };
    esp_err_t err = usb_new_phy(&phy, &s_phy);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "USB PHY: %s", esp_err_to_name(err));
        return;
    }
    xTaskCreatePinnedToCore(tusb_task, "tinyusb", 6144, NULL, 5, NULL, 1);
}

/* ----------------------------------------------------------- leaving */

/* Full chip reset through the RTC watchdog, as the RESET button (as ota.c's POST /api/restart?hard=1). */
static void hard_reset(void)
{
    wdt_hal_context_t rtc = RWDT_HAL_CONTEXT_DEFAULT();
    wdt_hal_init(&rtc, WDT_RWDT, 0, false);
    wdt_hal_write_protect_disable(&rtc);
    wdt_hal_config_stage(&rtc, WDT_STAGE0, 2000, WDT_STAGE_ACTION_RESET_RTC);
    wdt_hal_enable(&rtc);
    wdt_hal_write_protect_enable(&rtc);
    for (;;) vTaskDelay(1);
}

static void leave(const char *why) __attribute__((noreturn));
static void leave(const char *why)
{
    atomic_store(&s_leaving, true);
    uint32_t now = bridge_now_ms();
    taskENTER_CRITICAL(&s_mux);
    snprintf(s_st.exit, sizeof(s_st.exit), "%s", why);
    s_st.exit_ms = now;
    taskEXIT_CRITICAL(&s_mux);
    ESP_LOGW(TAG, "leaving drive mode (%s): %s", why, s_cfg.soft_exit ? "software restart" : "full chip reset");
    tud_disconnect();   /* the host sees the drive go away; then the flash write cannot disturb it */
    vTaskDelay(pdMS_TO_TICKS(300));
    persist();
    if (s_cfg.soft_exit) esp_restart();
    hard_reset();
    for (;;) vTaskDelay(1);
}

/* esp_restart() from elsewhere in drive mode (POST /api/restart, an OTA update): record it. */
static void on_shutdown(void)
{
    if (atomic_load(&s_leaving)) return;
    taskENTER_CRITICAL(&s_mux);
    snprintf(s_st.exit, sizeof(s_st.exit), "restart");
    s_st.exit_ms = bridge_now_ms();
    taskEXIT_CRITICAL(&s_mux);
    tud_disconnect();
    persist();
}

void drive_mode_run(void)
{
    s_start_ms = bridge_now_ms();
    memset(&s_st, 0, sizeof(s_st));
    s_st.version = DRIVE_STATS_VERSION;
    s_st.session = next_session();
    snprintf(s_st.reset, sizeof(s_st.reset), "%s", reset_word());
    snprintf(s_st.exit, sizeof(s_st.exit), "running");
    s_st.csv_bytes = s_loc.h.len;
    s_st.csv_crc = s_loc.h.crc;
    s_st.cfg = s_cfg;
    s_st.cluster = s_disk.spc * VDISK_SECTOR;
    s_st.file_sectors = s_disk.file_sectors;

    bridge_state_t *b = bridge_state_lock();
    b->drive.active = true;
    bridge_state_unlock();
    bridge_log_event("drive mode: %s, %" PRIu32 " MB, cobra.csv %" PRIu32 " bytes", drive_layout_word(&s_cfg),
                     s_cfg.size_mb, s_loc.h.len);

    usb_start();                 /* a host that powers us looks for a drive soon after power-on */
    status_led_start();
    ota_start();                 /* firmware info for the API; the image is verified (checked at boot) */
    persist();
    esp_register_shutdown_handler(on_shutdown);

    bool web_up = false;
    uint32_t last_persist = bridge_now_ms(), away_since = 0;
    bool pending = false;        /* a milestone waits for a quiet bus */
    drive_stats_t prev = s_st;
    for (;;) {
        uint32_t now = bridge_now_ms();
        drive_stats_t st;
        stats_copy(&st);
        bool done = st.file_sectors ? st.file_sectors_read >= st.file_sectors : st.dir_reads > 0;
        b = bridge_state_lock();
        b->drive.file_read = done;
        bridge_state_unlock();

        if (!web_up && (now - s_start_ms >= s_cfg.wifi_delay_s * 1000u || done)) {
            web_start();
            web_up = true;
            b = bridge_state_lock();
            b->started = true;
            bridge_state_unlock();
        }
        if (s_exit_req) leave(s_exit_req);
        if (now - s_start_ms >= s_cfg.timeout_s * 1000u) leave("timeout");

        bool ej;
        taskENTER_CRITICAL(&s_mux);
        ej = s_ejected;
        taskEXIT_CRITICAL(&s_mux);
        bool away = st.suspended || !st.mounted || ej;
        if (s_cfg.leave_when_done && done && away) {
            if (!away_since) away_since = now ? now : 1;
            else if (now - away_since >= s_cfg.done_grace_s * 1000u) leave("host_gone");
        } else {
            away_since = 0;
        }

        bool milestone = (st.mounts && !prev.mounts) ||
                         (st.first_read_ms && !prev.first_read_ms) ||
                         (st.first_file_read_ms && !prev.first_file_read_ms) || (st.file_done_ms && !prev.file_done_ms);
        pending = pending || milestone;
        drive_stats_t x = st;
        x.written_ms = prev.written_ms;   /* persist() itself changes it */
        bool changed = memcmp(&x, &prev, sizeof(x)) != 0;
        uint32_t last_bus = s_last_bus_ms;
        bool quiet = last_bus && now - last_bus >= PERSIST_QUIET_MS;   /* and the host has done something */
        if (quiet && (pending || (changed && now - last_persist >= PERSIST_EVERY_MS))) {
            persist();
            last_persist = now;
            prev = st;
            pending = false;
        }
        vTaskDelay(pdMS_TO_TICKS(LOOP_MS));
    }
}

/* ----------------------------------------------------------- HTTP API */

static esp_err_t send_json(httpd_req_t *req, const char *status, const char *body)
{
    web_cors(req);
    httpd_resp_set_status(req, status);
    httpd_resp_set_type(req, "application/json");
    httpd_resp_set_hdr(req, "Cache-Control", "no-store");
    return httpd_resp_sendstr(req, body);
}

static esp_err_t send_err(httpd_req_t *req, const char *status, const char *code, const char *detail)
{
    char body[320];
    snprintf(body, sizeof(body), "{\"ok\":false,\"error\":\"%s\",\"detail\":\"%s\"}\n", code, detail);
    return send_json(req, status, body);
}

/* GET /api/drive: the "drive" line, then the live session (drive mode) or the last stored one. */
static esp_err_t drive_get(httpd_req_t *req)
{
    char *line = malloc(LINE_CAP);
    if (!line) return send_err(req, "500 Internal Server Error", "no_memory", "out of memory");
    csv_loc_t loc;
    bool have = !s_active ? store_find(&loc) : (loc = s_loc, true);
    arm_t a;
    bool arm = armed(&a);
    uint32_t now = bridge_now_ms();
    int k = snprintf(line, LINE_CAP, "{\"t\":\"drive\",\"mode\":\"%s\",\"armed\":%s,\"arm\":", s_active ? "drive" : "bridge",
                     arm ? "true" : "false");
    if (arm) k += (int)drive_cfg_json(line + k, (size_t)(LINE_CAP - k), &a.cfg, 0);
    else k += snprintf(line + k, (size_t)(LINE_CAP - k), "null");
    if (have)
        k += snprintf(line + k, (size_t)(LINE_CAP - k),
                      ",\"csv\":{\"bytes\":%" PRIu32 ",\"crc\":\"%08" PRIx32 "\",\"seq\":%" PRIu32 ",\"slot\":\"%s\"}",
                      loc.h.len, loc.h.crc, loc.h.seq, loc.part->label);
    else
        k += snprintf(line + k, (size_t)(LINE_CAP - k), ",\"csv\":null");
    k += snprintf(line + k, (size_t)(LINE_CAP - k), ",\"csv_max\":%u", (unsigned)CSV_MAX);
    if (s_active) {
        uint32_t left = s_cfg.timeout_s * 1000u - (now - s_start_ms);
        k += snprintf(line + k, (size_t)(LINE_CAP - k), ",\"cfg\":");
        k += (int)drive_cfg_json(line + k, (size_t)(LINE_CAP - k), &s_cfg, s_disk.spc * VDISK_SECTOR);
        k += snprintf(line + k, (size_t)(LINE_CAP - k), ",\"remaining_s\":%" PRIu32 ",\"disk_sectors\":%" PRIu32
                      ",\"usb_task_loops\":%" PRIu32 ",\"usb_events_waiting\":%s",
                      left / 1000, s_disk.disk_sectors, s_usb_loops, tud_task_event_ready() ? "true" : "false");
    }
    k += snprintf(line + k, (size_t)(LINE_CAP - k), ",\"reset\":\"%s\",\"up_ms\":%" PRIu32 ",\"heap_free\":%" PRIu32 "}\n",
                  reset_word(), now, (uint32_t)esp_get_free_heap_size());
    web_cors(req);
    httpd_resp_set_type(req, "application/x-ndjson");
    httpd_resp_set_hdr(req, "Cache-Control", "no-store");
    esp_err_t err = httpd_resp_send_chunk(req, line, k);
    drive_stats_t st;
    size_t n = 0;
    if (s_active) {
        stats_copy(&st);
        n = drive_stats_json(line, LINE_CAP, "drive_session", &st, true, now);
    } else if (nvs_get("last", &st, sizeof(st)) && st.version == DRIVE_STATS_VERSION) {
        n = drive_stats_json(line, LINE_CAP, "drive_last", &st, false, 0);
    }
    if (n && err == ESP_OK) err = httpd_resp_send_chunk(req, line, (ssize_t)n);
    free(line);
    if (err != ESP_OK) return err;
    return httpd_resp_send_chunk(req, NULL, 0);
}

/* GET /api/drive/csv: the stored file as it is. */
static esp_err_t csv_get(httpd_req_t *req)
{
    csv_loc_t loc;
    bool have = s_active ? (loc = s_loc, true) : store_find(&loc);
    if (!have) return send_err(req, "404 Not Found", "no_csv", "no CSV stored");
    char *buf = malloc(CHUNK);
    if (!buf) return send_err(req, "500 Internal Server Error", "no_memory", "out of memory");
    web_cors(req);
    httpd_resp_set_type(req, "text/csv");
    httpd_resp_set_hdr(req, "Cache-Control", "no-store");
    esp_err_t err = ESP_OK;
    for (uint32_t done = 0; done < loc.h.len && err == ESP_OK;) {
        uint32_t n = loc.h.len - done < CHUNK ? loc.h.len - done : CHUNK;
        err = esp_partition_read(loc.part, loc.off + STORE_HDR + done, buf, n);
        if (err == ESP_OK) err = httpd_resp_send_chunk(req, buf, (ssize_t)n);
        done += n;
    }
    free(buf);
    if (err != ESP_OK) return err;
    return httpd_resp_send_chunk(req, NULL, 0);
}

/* POST /api/drive/csv: raw CSV body into the store of the slot that is not running. */
static esp_err_t csv_upload(httpd_req_t *req)
{
    size_t total = req->content_len;
    if (total == 0) return send_err(req, "400 Bad Request", "empty", "empty body (Content-Length 0 or missing)");
    if (total > CSV_MAX) {
        char d[96];
        snprintf(d, sizeof(d), "%u bytes; at most %u", (unsigned)total, (unsigned)CSV_MAX);
        return send_err(req, "413 Payload Too Large", "too_large", d);
    }
    const esp_partition_t *p = esp_ota_get_next_update_partition(NULL);
    if (!p || p->size < STORE_SIZE * 2) return send_err(req, "500 Internal Server Error", "no_slot", "no OTA slot for the store");
    uint32_t off = (uint32_t)p->size - STORE_SIZE;
    uint32_t img = image_len(p);
    if (img > off) {
        char d[128];
        snprintf(d, sizeof(d), "the image in %s is %u bytes and reaches into the store at %u", p->label, (unsigned)img,
                 (unsigned)off);
        return send_err(req, "507 Insufficient Storage", "slot_full", d);
    }
    bridge_state_t *b = bridge_state_lock();
    bool ota = b->fw.upload_running;
    bridge_state_unlock();
    if (ota) return send_err(req, "409 Conflict", "busy", "an OTA upload is running");

    csv_loc_t cur;
    uint32_t seq = store_find(&cur) ? cur.h.seq + 1 : 1;
    uint32_t span = (uint32_t)((total + 4095) / 4096 * 4096);
    esp_err_t err = esp_partition_erase_range(p, off, STORE_HDR);   /* header first: the old copy is invalid */
    if (err == ESP_OK) err = esp_partition_erase_range(p, off + STORE_HDR, span);
    if (err != ESP_OK) return send_err(req, "500 Internal Server Error", "flash", esp_err_to_name(err));

    uint8_t *buf = malloc(CHUNK);
    if (!buf) return send_err(req, "500 Internal Server Error", "no_memory", "out of memory");
    csv_scan_t scan;
    csv_scan_init(&scan);
    uint32_t crc = 0;
    size_t done = 0;
    int timeouts = 0;
    const char *fail = NULL;
    while (done < total) {
        size_t want = total - done < CHUNK ? total - done : CHUNK;
        int n = httpd_req_recv(req, (char *)buf, want);
        if (n == HTTPD_SOCK_ERR_TIMEOUT && ++timeouts < 6) continue;
        if (n <= 0) { fail = "upload interrupted"; break; }
        timeouts = 0;
        csv_scan_feed(&scan, buf, (size_t)n);
        crc = drive_crc32(crc, buf, (size_t)n);
        if (esp_partition_write(p, off + STORE_HDR + done, buf, (size_t)n) != ESP_OK) { fail = "flash write failed"; break; }
        done += (size_t)n;
    }
    csv_scan_end(&scan);
    if (fail) {
        free(buf);
        return send_err(req, "400 Bad Request", "upload", fail);
    }
    const char *bad = csv_scan_error(&scan);
    if (bad) {
        free(buf);
        return send_err(req, "400 Bad Request", "bad_csv", bad);
    }
    /* Read it back before it counts. */
    uint32_t back = 0;
    for (uint32_t r = 0; r < total && !fail;) {
        uint32_t n = (uint32_t)total - r < CHUNK ? (uint32_t)total - r : CHUNK;
        if (esp_partition_read(p, off + STORE_HDR + r, buf, n) != ESP_OK) fail = "flash read failed";
        back = drive_crc32(back, buf, n);
        r += n;
    }
    free(buf);
    if (fail || back != crc) return send_err(req, "500 Internal Server Error", "flash", fail ? fail : "read-back CRC differs");
    store_hdr_t h = { .magic = STORE_MAGIC, .len = (uint32_t)total, .crc = crc, .seq = seq };
    h.hdr_crc = hdr_crc(&h);
    err = esp_partition_write(p, off, &h, sizeof(h));
    if (err != ESP_OK) return send_err(req, "500 Internal Server Error", "flash", esp_err_to_name(err));

    char *body = malloc(1400);
    if (!body) return send_err(req, "500 Internal Server Error", "no_memory", "out of memory");
    int k = snprintf(body, 1400,
                     "{\"ok\":true,\"bytes\":%u,\"crc\":\"%08" PRIx32 "\",\"seq\":%" PRIu32 ",\"slot\":\"%s\",\"lines\":%" PRIu32
                     ",\"end_line\":%s,\"warnings\":",
                     (unsigned)total, crc, seq, p->label, scan.lines, scan.end_lines ? "true" : "false");
    size_t w = csv_scan_warnings_json(&scan, body + k, (size_t)(1400 - k - 4));
    if (!w) k += snprintf(body + k, (size_t)(1400 - k), "[\"(warnings too long to list)\"]");
    else k += (int)w;
    snprintf(body + k, (size_t)(1400 - k), "}\n");
    ESP_LOGI(TAG, "CSV stored: %u bytes, CRC %08" PRIx32 ", seq %" PRIu32 " in %s", (unsigned)total, crc, seq, p->label);
    bridge_log_event("drive: CSV stored, %u bytes, CRC %08" PRIx32, (unsigned)total, crc);
    esp_err_t r = send_json(req, "200 OK", body);
    free(body);
    return r;
}

/*
 * ?reboot_remote=1 (owner's request, 2026-12-05): send the remote reboot (0x24) and restart into
 * drive mode at once, without usb_bridge_shutdown()'s port-off wait, so the drive is there when the
 * rebooted remote looks for one. On 6.1.9 a 0x24 with no drive present left the remote off USB
 * until its power button was pressed (AGENTS.md); this tests whether a drive changes that.
 */
static void reboot_restart_task(void *arg)
{
    (void)arg;
    vTaskDelay(pdMS_TO_TICKS(200));   /* let the reply go out */
    ctl_request_t cr = { 0 };
    cr.cmd.kind = CTL_CMD_REBOOT;
    ctl_result_t res = { 0 };
    ctl_slot_rc_t rc = ctl_slot_submit(&cr, &res);
    bool sent = rc == CTL_SLOT_DONE && res.code == CTL_RES_SENT;
    ESP_LOGW(TAG, "remote reboot (0x24) %s; restarting into drive mode now", sent ? "sent" : "NOT sent");
    bridge_log_event("drive: remote reboot (0x24) %s before restart", sent ? "sent" : "not sent");
    vTaskDelay(pdMS_TO_TICKS(30));    /* the frame is on the wire */
    esp_restart();
}

static void restart_task(void *arg)
{
    (void)arg;
    vTaskDelay(pdMS_TO_TICKS(500));   /* let the reply go out */
    usb_bridge_shutdown();            /* the remote (if any) sees the host leave; sends nothing */
    ESP_LOGW(TAG, "restarting into drive mode");
    esp_restart();
}

/* POST /api/drive/start: write the arm record; restart into drive mode unless "restart":false. */
static esp_err_t start_post(httpd_req_t *req)
{
    if (s_active) return send_err(req, "409 Conflict", "in_drive_mode", "already in drive mode; POST /api/drive/stop first");
    char body[DRIVE_BODY_MAX + 1];
    size_t len = req->content_len, got = 0;
    if (len > DRIVE_BODY_MAX) return send_err(req, "400 Bad Request", "too_long", "body too long");
    int timeouts = 0;
    while (got < len) {
        int n = httpd_req_recv(req, body + got, len - got);
        if (n == HTTPD_SOCK_ERR_TIMEOUT && ++timeouts < 3) continue;
        if (n <= 0) return ESP_FAIL;
        got += (size_t)n;
    }
    body[got] = 0;
    arm_t a = { 0 };
    drive_cfg_default(&a.cfg);
    bool restart = true;
    const char *err = drive_cfg_parse(body, got, &a.cfg, &restart);
    if (err) return send_err(req, "400 Bad Request", "bad_option", err);
    char q[48], qv[8];
    bool reboot_remote = httpd_req_get_url_query_str(req, q, sizeof(q)) == ESP_OK &&
                         httpd_query_key_value(q, "reboot_remote", qv, sizeof(qv)) == ESP_OK && !strcmp(qv, "1");
    if (reboot_remote && !restart)
        return send_err(req, "400 Bad Request", "bad_option", "reboot_remote needs a restart");

    const esp_partition_t *run = esp_ota_get_running_partition();
    esp_ota_img_states_t st;
    if (esp_ota_get_state_partition(run, &st) == ESP_OK && st == ESP_OTA_IMG_PENDING_VERIFY)
        return send_err(req, "503 Service Unavailable", "not_verified",
                        "running image not verified yet (20 s after an update); try again then");
    csv_loc_t loc;
    if (!store_find(&loc)) return send_err(req, "409 Conflict", "no_csv", "no CSV stored: POST /api/drive/csv first");
    vdisk_t d;
    vdisk_opts_t o;
    drive_cfg_vdisk(&a.cfg, loc.h.len, 0, &o);
    err = vdisk_setup(&d, &o);
    if (err) return send_err(req, "400 Bad Request", "bad_layout", err);
    a.csv_seq = loc.h.seq;
    a.csv_crc = loc.h.crc;
    esp_err_t e = nvs_put("arm", &a, sizeof(a));
    if (e != ESP_OK) return send_err(req, "500 Internal Server Error", "nvs", esp_err_to_name(e));

    char cfg[320], out[512];
    drive_cfg_json(cfg, sizeof(cfg), &a.cfg, d.spc * VDISK_SECTOR);
    snprintf(out, sizeof(out), "{\"ok\":true,\"armed\":true,\"restarting\":%s,\"reboot_remote\":%s,\"cfg\":%s,\"csv_bytes\":%" PRIu32 "}\n",
             restart ? "true" : "false", reboot_remote ? "true" : "false", cfg, loc.h.len);
    ESP_LOGW(TAG, "drive mode armed (%s)%s", drive_layout_word(&a.cfg), restart ? ", restarting into it" : " for the next boot");
    bridge_log_event("drive mode armed (%s)%s", drive_layout_word(&a.cfg), restart ? ", restarting" : " for the next boot");
    esp_err_t r = send_json(req, "200 OK", out);
    if (reboot_remote) {
        if (xTaskCreate(reboot_restart_task, "drive_reboot", 4096, NULL, 10, NULL) != pdPASS) reboot_restart_task(NULL);
    } else if (restart && xTaskCreate(restart_task, "drive_restart", 3072, NULL, 10, NULL) != pdPASS) restart_task(NULL);
    return r;
}

/* POST /api/drive/stop: in drive mode leave it (restart into the normal bridge); otherwise disarm. */
static esp_err_t stop_post(httpd_req_t *req)
{
    if (s_active) {
        esp_err_t r = send_json(req, "200 OK", "{\"ok\":true,\"leaving\":true}\n");
        s_exit_req = "api";
        return r;
    }
    bool was = armed(NULL);
    esp_err_t e = nvs_del("arm");
    if (e != ESP_OK) return send_err(req, "500 Internal Server Error", "nvs", esp_err_to_name(e));
    return send_json(req, "200 OK", was ? "{\"ok\":true,\"disarmed\":true}\n" : "{\"ok\":true,\"disarmed\":false}\n");
}

/*
 * GET /api/drive/image?lba=N&count=M: raw sectors (512 bytes each, count 1..64) of the virtual disk, for
 * checking it with a normal FAT reader over WiFi (tools/drive.py image). In drive mode: the disk the USB
 * host sees (host writes not included; nothing is counted). Otherwise: the disk drive mode would build
 * from the stored CSV, with layout, names, size_mb and cluster from the query as for /api/drive/start.
 */
static esp_err_t image_get(httpd_req_t *req)
{
    char q[160] = "", v[24];
    httpd_req_get_url_query_str(req, q, sizeof(q));
    uint32_t lba = 0, count = 1;
    if (httpd_query_key_value(q, "lba", v, sizeof(v)) == ESP_OK) lba = (uint32_t)strtoul(v, NULL, 10);
    if (httpd_query_key_value(q, "count", v, sizeof(v)) == ESP_OK) count = (uint32_t)strtoul(v, NULL, 10);
    if (count < 1 || count > 64) return send_err(req, "400 Bad Request", "bad_count", "count must be 1..64");

    static vdisk_t d;          /* httpd runs one handler at a time */
    static csv_loc_t loc;
    void *ctx = NULL;
    if (s_active) {
        d = s_disk;
    } else {
        if (!store_find(&loc)) return send_err(req, "409 Conflict", "no_csv", "no CSV stored");
        char body[200];
        int k = snprintf(body, sizeof(body), "{");
        static const char *const keys[] = { "layout", "names" };
        for (size_t i = 0; i < 2; i++)
            if (httpd_query_key_value(q, keys[i], v, sizeof(v)) == ESP_OK && strspn(v, "abcdefghijklmnopqrstuvwxyz0123456789_") == strlen(v))
                k += snprintf(body + k, sizeof(body) - (size_t)k, "%s\"%s\":\"%s\"", k > 1 ? "," : "", keys[i], v);
        static const char *const nums[] = { "size_mb", "cluster" };
        for (size_t i = 0; i < 2; i++)
            if (httpd_query_key_value(q, nums[i], v, sizeof(v)) == ESP_OK)
                k += snprintf(body + k, sizeof(body) - (size_t)k, "%s\"%s\":%lu", k > 1 ? "," : "", nums[i], strtoul(v, NULL, 10));
        snprintf(body + k, sizeof(body) - (size_t)k, "}");
        drive_cfg_t cfg;
        drive_cfg_default(&cfg);
        bool restart;
        const char *err = drive_cfg_parse(body, strlen(body), &cfg, &restart);
        if (err) return send_err(req, "400 Bad Request", "bad_option", err);
        vdisk_opts_t o;
        drive_cfg_vdisk(&cfg, loc.h.len, volume_id(&loc), &o);
        err = vdisk_setup(&d, &o);
        if (err) return send_err(req, "400 Bad Request", "bad_layout", err);
        ctx = &loc;
    }
    if (lba >= d.disk_sectors || count > d.disk_sectors - lba)
        return send_err(req, "416 Range Not Satisfiable", "bad_lba", "past the end of the disk");
    uint8_t *sec = malloc(VDISK_SECTOR);
    if (!sec) return send_err(req, "500 Internal Server Error", "no_memory", "out of memory");
    web_cors(req);
    httpd_resp_set_type(req, "application/octet-stream");
    char hdr[16];
    snprintf(hdr, sizeof(hdr), "%" PRIu32, d.disk_sectors);
    httpd_resp_set_hdr(req, "X-Disk-Sectors", hdr);
    esp_err_t e = ESP_OK;
    for (uint32_t i = 0; i < count && e == ESP_OK; i++) {
        bool ok = true;
        vdisk_read(&d, lba + i, sec, rd_flash, ctx, &ok);
        if (!ok) { e = ESP_FAIL; break; }
        e = httpd_resp_send_chunk(req, (const char *)sec, VDISK_SECTOR);
    }
    free(sec);
    if (e != ESP_OK) return e;
    return httpd_resp_send_chunk(req, NULL, 0);
}

static esp_err_t busy_wrap(httpd_req_t *req, esp_err_t (*fn)(httpd_req_t *))
{
    bool expected = false;
    if (!atomic_compare_exchange_strong(&s_store_busy, &expected, true))
        return send_err(req, "409 Conflict", "busy", "another drive request is running");
    esp_err_t r = fn(req);
    atomic_store(&s_store_busy, false);
    return r;
}

static esp_err_t csv_post(httpd_req_t *req)
{
    if (s_active) return send_err(req, "409 Conflict", "in_drive_mode", "the drive is in use; POST /api/drive/stop first");
    return busy_wrap(req, csv_upload);
}

static esp_err_t start_post_wrap(httpd_req_t *req)
{
    return busy_wrap(req, start_post);
}

void drive_register(httpd_handle_t server)
{
    const httpd_uri_t uris[] = {
        { .uri = "/api/drive", .method = HTTP_GET, .handler = drive_get },
        { .uri = "/api/drive/csv", .method = HTTP_GET, .handler = csv_get },
        { .uri = "/api/drive/csv", .method = HTTP_POST, .handler = csv_post },
        { .uri = "/api/drive/start", .method = HTTP_POST, .handler = start_post_wrap },
        { .uri = "/api/drive/stop", .method = HTTP_POST, .handler = stop_post },
        { .uri = "/api/drive/image", .method = HTTP_GET, .handler = image_get },
    };
    for (size_t i = 0; i < sizeof(uris) / sizeof(uris[0]); i++)
        ESP_ERROR_CHECK(httpd_register_uri_handler(server, &uris[i]));
}
