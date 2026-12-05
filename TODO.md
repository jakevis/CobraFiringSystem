# To do

Things set aside for later, not in priority order.

## Bridge firmware

- **Better WiFi setup page.** Scan for nearby networks and let the owner pick
  one, show signal strength and connection progress, and report a wrong
  password clearly. Model it on the setup flow of the owner's other ESP32 meter
  firmware. Today it is a bare name-and-password form.
- **Status page on a phone.** The modules table is wider than a phone screen.
- **Downgrade protection for updates.** An older correctly signed image can
  still be uploaded.

## Control from the phone

- Bench-test the four settings messages (identify blink, remote channel,
  module channel, module output mode), then enable them in the firmware.
- Paired, encrypted Bluetooth control channel; settings first, then mode
  changes, then firing.

## Apps

- iPhone/iPad app over Bluetooth.
- Direct iPad mode without the bridge (M-series iPad, app-bundled USB
  driver). Parked.

## Protocol unknowns

- Byte 7 of the heartbeat (`20`, occasionally `73`).
- Byte 17 of the module record (`a4`).
- The two bytes after the script name in the script header.
- Where a pulse time sits in an event record.
- Why the remote sometimes goes silent on USB until replugged.
