/*
 * TinyUSB configuration for drive mode (main/drive.c): device role only, one
 * mass-storage interface, full speed. main/CMakeLists.txt hands this
 * directory to the espressif/tinyusb component. The USB host side (normal
 * bridge mode) does not use TinyUSB.
 */
#pragma once

#ifndef CFG_TUSB_MCU
#error CFG_TUSB_MCU must be defined (the tinyusb component sets it)
#endif

#define CFG_TUSB_OS               OPT_OS_FREERTOS
#define CFG_TUSB_OS_INC_PATH      freertos/
#define CFG_TUSB_DEBUG            0

#define CFG_TUD_ENABLED           1
#define CFG_TUD_MAX_SPEED         OPT_MODE_FULL_SPEED
#define CFG_TUD_DWC2_SLAVE_ENABLE 1
#define CFG_TUD_ENDPOINT0_SIZE    64

#define CFG_TUSB_MEM_SECTION
#define CFG_TUSB_MEM_ALIGN        __attribute__((aligned(4)))

#define CFG_TUD_CDC               0
#define CFG_TUD_MSC               1
#define CFG_TUD_HID               0
#define CFG_TUD_MIDI              0
#define CFG_TUD_VENDOR            0
#define CFG_TUD_MTP               0

/* Bytes per READ(10)/WRITE(10) callback: 8 sectors. */
#define CFG_TUD_MSC_EP_BUFSIZE    4096
