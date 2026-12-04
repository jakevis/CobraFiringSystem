#!/usr/bin/env python3
"""Passive, timestamped capture of the 18R2 serial link. Standard library only.

The port is opened read-only, so this tool cannot send data to the remote.
Note that opening a serial port still raises DTR/RTS, which the remote can
see as "a host connected".

Usage:
    tools/capture.py LABEL [--port /dev/cu.usbmodem1101] [--baud 115200]

While it runs, type a note and press Return to drop a marker into the log
(for example "key to TEST" or "pressed SYNC"). Ctrl-C stops the capture.

Output goes to captures/private/ (git-ignored) as:
    <time>-<label>.jsonl   one JSON object per event: t (seconds), kind, hex/text
    <time>-<label>.bin     the raw bytes, concatenated
"""
import argparse
import glob
import json
import os
import select
import sys
import termios
import time

BAUDS = {b: getattr(termios, f"B{b}") for b in
         (9600, 19200, 38400, 57600, 115200, 230400) if hasattr(termios, f"B{b}")}


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("label", help="what this capture is, e.g. idle-disarmed")
    ap.add_argument("--port", help="serial device (default: the only /dev/cu.usbmodem*)")
    ap.add_argument("--baud", type=int, default=115200, choices=sorted(BAUDS),
                    help="only matters if the link is a real UART behind a bridge chip")
    ap.add_argument("--out", default=os.path.join(os.path.dirname(__file__), "..", "captures", "private"))
    args = ap.parse_args()

    port = args.port
    if not port:
        found = glob.glob("/dev/cu.usbmodem*")
        if len(found) != 1:
            sys.exit(f"Expected one /dev/cu.usbmodem*, found {found or 'none'}; pass --port")
        port = found[0]

    os.makedirs(args.out, exist_ok=True)
    base = os.path.join(args.out, time.strftime("%Y%m%d-%H%M%S-") + args.label)

    fd = os.open(port, os.O_RDONLY | os.O_NOCTTY | os.O_NONBLOCK)
    attrs = termios.tcgetattr(fd)
    attrs[0] = 0                                        # iflag: no translation
    attrs[1] = 0                                        # oflag
    attrs[2] = termios.CS8 | termios.CREAD | termios.CLOCAL
    attrs[3] = 0                                        # lflag: raw
    attrs[4] = attrs[5] = BAUDS[args.baud]
    termios.tcsetattr(fd, termios.TCSANOW, attrs)

    t0 = time.monotonic()
    total = 0
    print(f"Listening on {port} at {args.baud} (read-only). Type a note + Return to mark. Ctrl-C to stop.")
    with open(base + ".jsonl", "w") as log, open(base + ".bin", "wb") as raw:
        def event(kind, **fields):
            log.write(json.dumps({"t": round(time.monotonic() - t0, 6), "kind": kind, **fields}) + "\n")
            log.flush()

        event("start", port=port, baud=args.baud, label=args.label,
              wall=time.strftime("%Y-%m-%dT%H:%M:%S%z"))
        try:
            while True:
                ready, _, _ = select.select([fd, sys.stdin], [], [], 1.0)
                if fd in ready:
                    try:
                        data = os.read(fd, 4096)
                    except BlockingIOError:
                        continue                        # woke with nothing to read yet
                    if not data:
                        event("closed")
                        print("Port closed by the device.")
                        break
                    total += len(data)
                    raw.write(data)
                    raw.flush()
                    event("rx", n=len(data), hex=data.hex())
                    text = "".join(chr(b) if 32 <= b < 127 else "." for b in data)
                    print(f"{time.monotonic() - t0:9.3f}  {data.hex(' ')}  |{text}|")
                if sys.stdin in ready:
                    note = sys.stdin.readline().strip()
                    if note:
                        event("mark", text=note)
                        print(f"{time.monotonic() - t0:9.3f}  -- mark: {note}")
        except KeyboardInterrupt:
            pass
        finally:
            event("stop", bytes=total)
            os.close(fd)
    print(f"\n{total} bytes captured -> {base}.jsonl")


if __name__ == "__main__":
    main()
