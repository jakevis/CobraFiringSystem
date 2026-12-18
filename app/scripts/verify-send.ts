/**
 * Unit checks for "Send to remote": which way the file is loaded
 * (`sendRoute` in src/lib/remoteRestart.ts), following the restart
 * (`advanceRestart`), and the stored-size check. No device or bridge needed.
 * Part of `npm test`.
 */
import { parseStatus } from "../src/api/status";
import { advanceRestart, MANUAL_HUB, RESTART_LATE_MS, SendSeen, sendRoute, utf8Bytes } from "../src/lib/remoteRestart";

let pass = 0;
let fail = 0;
function check(name: string, actual: unknown, expected: unknown): void {
  if (JSON.stringify(actual) === JSON.stringify(expected)) pass++;
  else {
    fail++;
    console.log(`FAIL ${name}: got ${JSON.stringify(actual)} want ${JSON.stringify(expected)}`);
  }
}

// ---------------------------------------------------------------- usbdev parsing

const HUB_LINE = '{"t":"usbdev","addr":1,"vid":"1A40","pid":"0101","class":9,"speed":"full","parent":0,"port":1,"ifaces":[9],"n_if":1,"mfr":"","product":"USB 2.0 Hub","cobra":false}';
const REMOTE_BEHIND = '{"t":"usbdev","addr":2,"vid":"2504","pid":"0300","class":2,"speed":"full","parent":1,"port":4,"ifaces":[2,10],"n_if":2,"mfr":"COBRA FIRING SYSTEMS","product":"COBRA 18R2","cobra":true}';
const REMOTE_DIRECT = '{"t":"usbdev","addr":3,"vid":"2504","pid":"0300","class":2,"speed":"full","parent":0,"port":0,"ifaces":[2,10],"n_if":2,"mfr":"COBRA FIRING SYSTEMS","product":"COBRA 18R2","cobra":true}';
const st = parseStatus([HUB_LINE, REMOTE_BEHIND, '{"t":"usbdev","addr":4,"err":"open failed"}'].join("\n"), 0);
check(
  "usbdev: class, parent, port read",
  st.usbDevices.map((d) => [d.addr, d.class, d.parent, d.port, d.cobra]),
  [
    [1, 9, 0, 1, false],
    [2, 2, 1, 4, true],
    [4, null, null, null, false],
  ],
);
check("usbdev: parent null stays null", parseStatus('{"t":"usbdev","addr":2,"vid":"2504","pid":"0300","class":2,"parent":null,"cobra":true}', 0).usbDevices[0].parent, null);

// ---------------------------------------------------------------- which way

const direct = [{ cobra: true, class: 2, parent: 0 }];
const hub = [
  { cobra: false, class: 9, parent: 0 },
  { cobra: true, class: 2, parent: 1 },
];
const seen = (over: Partial<SendSeen> = {}): SendSeen => ({ fresh: true, usb: "open", mode: "TEST", running: false, usbDevices: direct, ...over });

check("route: direct, TEST, answering -> restart", sendRoute(seen()), { kind: "restart" });
check("route: from parsed status lines", sendRoute(seen({ usbDevices: parseStatus(REMOTE_DIRECT, 0).usbDevices })).kind, "restart");
check("route: behind a hub -> manual", sendRoute(seen({ usbDevices: hub })), { kind: "manual", why: MANUAL_HUB });
check("route: parsed hub lines -> manual", sendRoute(seen({ usbDevices: parseStatus([HUB_LINE, REMOTE_BEHIND].join("\n"), 0).usbDevices })).kind, "manual");
check("route: remote parent 0 but a hub on the bus -> manual", sendRoute(seen({ usbDevices: [{ cobra: false, class: 9, parent: 0 }, ...direct] })).kind, "manual");
check("route: remote on a hub (parent 1) with no hub line -> manual", sendRoute(seen({ usbDevices: [{ cobra: true, class: 2, parent: 1 }] })).kind, "manual");
check("route: parent unknown -> manual", sendRoute(seen({ usbDevices: [{ cobra: true, class: 2, parent: null }] })).kind, "manual");
check("route: no usbdev lines (older firmware) -> manual", sendRoute(seen({ usbDevices: [] })).kind, "manual");
check("route: remote absent (USB not open) -> manual", sendRoute(seen({ usb: "waiting", mode: null, usbDevices: [] })).kind, "manual");
check("route: USB open but no remote line -> manual", sendRoute(seen({ mode: null })).kind, "manual");
check("route: status out of date -> manual", sendRoute(seen({ fresh: false })).kind, "manual");
check("route: no status at all -> manual", sendRoute(null).kind, "manual");
check("route: ARMED, direct -> refused", sendRoute(seen({ mode: "ARMED" })).kind, "refused");
check("route: ARMED, on the hub -> refused", sendRoute(seen({ mode: "ARMED", usbDevices: hub })).kind, "refused");
check("route: ARMED says set TEST", (sendRoute(seen({ mode: "ARMED" })) as { why: string }).why.includes("TEST"), true);
check("route: script running -> refused", sendRoute(seen({ running: true })).kind, "refused");
check("route: ARMED in an old status is not trusted -> manual", sendRoute(seen({ mode: "ARMED", fresh: false })).kind, "manual");
check("route: a manual reason is one line", (sendRoute(seen({ usbDevices: hub })) as { why: string }).why.includes("\n"), false);

// ---------------------------------------------------------------- following the restart

const at = 1_000_000;
const gone = { fresh: false, usb: null, upMs: null, receivedAt: null };
check("restart: still the old bridge -> waiting", advanceRestart({ phase: "waiting", at }, { fresh: true, usb: "open", upMs: 600000, receivedAt: at + 1000 }, at + 1000), { phase: "waiting", at });
check("restart: bridge gone -> offline", advanceRestart({ phase: "waiting", at }, gone, at + 2000), { phase: "offline", at });
check("restart: bridge back, remote not open -> offline", advanceRestart({ phase: "offline", at }, { fresh: true, usb: "waiting", upMs: 3000, receivedAt: at + 12000 }, at + 12000), { phase: "offline", at });
check(
  "restart: restarted bridge with the remote open -> back",
  advanceRestart({ phase: "offline", at }, { fresh: true, usb: "open", upMs: 4000, receivedAt: at + 27000 }, at + 27000),
  { phase: "back", at, backAt: at + 27000 },
);
check("restart: never back -> late after 90 s", advanceRestart({ phase: "offline", at }, gone, at + RESTART_LATE_MS + 1), { phase: "late", at });
check(
  "restart: late, then back -> back",
  advanceRestart({ phase: "late", at }, { fresh: true, usb: "open", upMs: 2000, receivedAt: at + 120000 }, at + 120000),
  { phase: "back", at, backAt: at + 120000 },
);

// ---------------------------------------------------------------- stored size

check("bytes: ASCII", utf8Bytes("1,1,1,1,1,Opener\r\nend\r\n"), 23);
check("bytes: non-ASCII counted as UTF-8", [utf8Bytes("é"), utf8Bytes("€"), utf8Bytes("😀")], [2, 3, 4]);

console.log(`verify-send: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
