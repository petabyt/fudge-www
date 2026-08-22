# libpak web runtime: Bluetooth (`pak_bt_*`) implementation plan

Goal: implement the `bluetooth.h` host API on top of Web Bluetooth so modules like
`nothing-buds/nothing.c` can discover, connect to, and talk to real devices from the
browser demo — while keeping `npm run cli` working via a deletable dummy backend.

Scope decision: **nothing-buds subset first** (context, adapters, devices, bonding,
socket-over-GATT). Characteristic ops, watch/CCCD, callbacks and multi-worker sessions
are follow-up phases.

---

## 1. Contract inventory

From `libpak/include/bluetooth.h` (33 functions + 2 static inline helpers).

| Group | Functions | Phase |
|---|---|---|
| Context | `get_context`, `unref_context`, `is_enabled`, `is_supported` | 1 |
| Adapters | `get_n_adapters`, `get_adapter`, `unref_adapter` | 1 |
| Devices | `get_n_devices`, `get_device`, `unref_device`, `device_update`, `device_connect`, `device_disconnect`, `device_create_bond`, `get_manufacturer_data` | 2–3 |
| Sockets | `connect_to_service_channel`, `bt_write`, `bt_read`, `close_socket` | 3 |
| GATT chars | `get_gatt_service(-_uuid)`, `get_gatt_characteristic(-_uuid)`, `unref_*`, `read_characteristic`, `write_characteristic`, `read_characteristic_cached_value`, `watch_characteristic`, `set_watching_characteristic`, `set_cccd` | 5 |
| Callbacks | `set_device_callback` | 5 |

Reference semantics sources: `libpak/src/linux/bluez.c` (D-Bus), `libpak/src/android/bluetooth.c`
(JNI sockets/streams). Error codes from `pak.h`: `PAK_ERR_*` (-1..-9).

## 2. Hard constraints that shape the design

1. **Sync ABI**: module → import calls are synchronous JS. Web Bluetooth is
   promise-based ⇒ every blocking op needs a wait mechanism inside the import call.
2. **Web Bluetooth is main-thread-only**: `BluetoothDevice` & friends cannot be
   structured-cloned into workers, and `requestDevice()` requires user activation,
   which never reaches workers ⇒ real objects must be created *and stay* on the
   main thread; workers only ever see integer ids.
3. **Workers may block** (`Atomics.wait` is legal in workers) ⇒ module runs in the
   worker, BT calls park there; the page never freezes.
4. **No SAB / non-crossOriginIsolated pages cannot block at all** ⇒ degrade
   gracefully: BT ops return `PAK_ERR_UNSUPPORTED` + console hint. Dev server and
   Cloudflare `_headers` already emit COOP/COEP so this is theoretical.

## 3. Architecture

```
nothing.c (wasm, worker thread)            Main thread
   │ sync C calls                             ┌────────────────────────────┐
   ▼                                          │ MainBtAgent                │
env.pak_bt_* imports                          │  sessionId → SessionState   │
  (runtime.ts/bluetooth.ts)                   │  objId     → BT objects     │
   │ marshal linear-mem ⇄ JS                  │  deviceId  → claims/rings   │
   ▼                                          │  requestDevice() gestures   │
BtBridge.call(op, req) -> resp  (sync iface)  └─────┬──────────▲───────────┘
   ├── DirectBridge → DummyBackend        postMessage (requests/events)
   │                  (same thread)       ─────────────────────────────
   └── MailboxBridge → [SAB reply slots] ─► agent fulfils async, writes
                       + doorbell          result into SAB, Atomics.notify
```

### 3.1 Handle/object model

- **Main thread registry**: `Map<objId, Entry>` where Entry holds the actual
  `BluetoothDevice` / `GATTServer` / service/characteristic refs, cached metadata
  snapshots (name/mac/is_connected/is_bonded/btclass/mfg-data), and claim state.
- **Worker-side mirror**: `Map<ptr, {objId, kind}>` plus reverse lookup so events
  can find existing ptrs. `PakBt*` structs are allocated **in wasm linear memory**
  via the Module bump allocator (same strategy as `modPtr` today) and written with
  abi.ts types. `pak_bt_unref_*` frees the linear-memory block and drops both maps.
- objIds are strings (`"dev:1"`, `"sock:1"`, ...) unique per session.

### 3.2 Struct layouts (wasm32; `_pad_pointer` = char[0] because uintptr_t == 4)

Computed with abi.ts `struct()`/`fixedString()`:

```
PakBtAdapter           PakBtDevice                 PakGattService      PakGattCharacteristic
priv    u32  @0        priv         u32 @0         priv u32 @0         priv   u32 @0
address [64] @4        is_classic   i32 @4         uuid [37] @4        flags  i32 @4
name    [64] @68       is_connected i32 @8         handle u16 @42      uuid [37] @8
powered i32  @132       is_bonded    i32 @12        size=44             handle u16 @45
size=136               name   [64] @16                                 mtu   u16 @47
                       mac    [64] @80                                 size=52
                       btclass u32 @144
                       size=148
```

### 3.3 Mailbox protocol (MailboxBridge ⇄ MainBtAgent)

Per spawned session:

- One `MessageChannel` port pair.
- One SharedArrayBuffer (~64 KB) used as: reply slot + ring-buffer arena.
  - Reply slot: `[respSeq u32][status i32][rc i32][payloadLen u32][payload ≤16KB]`
  - State word: `[readyFlag i32]`
  - Ring buffers carved from the arena on `socket.open`: `[head u32][tail u32][data 8KB]`

**Request path (worker → main)**: `port.postMessage({sessionId, seq, op, args})`.
Structured clone is fine here — only the *reply* side needs shared memory.

**Reply path (main → worker)**: agent awaits the async BT call, writes
`{respSeq, status, rc, payload}` into the SAB, sets `readyFlag`,
`Atomics.notify()`.

**Blocking (worker side)**: handler does
`Atomics.wait(readyFlagArray, 0, oldVal, deadline)` in a seq-validating loop.
Timeout ⇒ wake, return `PAK_ERR_IO`. Default deadline 10 s unless the op carries
its own (`watch_characteristic(ms)`).

**Inbound streams to the worker** (never re-enter wasm while blocked):
- `{type:"bt-grant", deviceId, snapshot}` — after a successful `requestDevice()`
  in App.tsx. Populates the granted-device list behind `get_n_devices/get_device`.
- `{type:"bt-event", ...}` — `gattserverdisconnected` etc. Queued; drained at safe
  re-entry points: top of `idleTick()` and before any blocking `pak_bt_*` call.

**Notifications**: main-side `characteristicvaluechanged` handlers push bytes into
the session's SAB ring immediately and notify only when a reader is parked.
`pak_bt_read` drains the ring; empty + `PAK_BT_BLOCK` ⇒ wait until deadline;
empty + `PAK_BT_NO_BLOCK` ⇒ return 0 bytes.

**Capability short-circuit**: if the backend is synchronous (dummy), the bridge
resolves inline with zero blocking — `DirectBridge` simply calls it. This keeps
CLI/tests trivial and makes the dummy backend truly deletable.

### 3.4 Sequence: `transaction()` in nothing.c

```
C: pak_bt_write(conn, req, n)
   worker: copy n bytes out of linear memory → postMessage(write, socketId, bytes)
   worker: Atomics.wait …
   main:   txChar.writeValueWithResponse(bytes); SAB{rc:0}; notify
   worker: return 0
C: pak_bt_read(conn, resp, max)
   worker: ring empty → Atomics.wait(deadline)
   main:   notification arrives → push frame bytes into ring → notify
   worker: drain ring into linear memory → return byteCount
```

## 4. Function mapping notes

| Function | Implementation |
|---|---|
| `get_context` | lazily allocate opaque token struct; opens session with agent |
| `is_enabled` | `navigator.bluetooth.getAvailability()` snapshot (cached) |
| `is_supported(feat)` | BLE=1; ADVERTISING=`'onavailabilitychanged' in navigator.bluetooth` style probe; BTC/PERIPHERAL/AUDIO=0 |
| `get_n_adapters` / `get_adapter` | single implicit adapter ("web"); fill name/powered |
| `get_n_devices`/`get_device(filter)` | enumerate grants: BONDED ≈ granted, CONNECTED ≈ `gatt.connected`; alloc + fill PakBtDevice from cached snapshot |
| `device_update` | blocking refresh op; rewrite fields in linear memory |
| `device_connect` | `device.gatt.connect()`; update snapshot |
| `device_disconnect` | `gatt.disconnect()` |
| `device_create_bond` | no-op success — Web Bluetooth pairs implicitly on first GATT access |
| `get_manufacturer_data` | best-effort from last advertisement via `watchAdvertisements()`; else len 0 |
| `connect_to_service_channel(dev, uuid)` | **socket-over-GATT convention**: getService(uuid) → TX = first write-capable characteristic (prefer `write` over `writeWithoutResponse`), RX = first notify/indicate characteristic; `startNotifications(RX)`; create ring; return socket ptr |
| `bt_write(socket,…)` | forward bytes to TX characteristic (writeWithResponse) |
| `bt_read(socket,…)` | ring drain per §3.3; rc = bytes read (>0 ok, 0 none, <0 error) |
| `close_socket` | stopNotifications, release claim, free ring + ptr |

## 5. Work breakdown (files)

| File | New/modify | Contents |
|---|---|---|
| `src/pak/bt/types.ts` | new | op/request/response unions, `PakErr`, backend + bridge interfaces, capability flags |
| `src/pak/bt/dummy.ts` | new (deletable) | sync backend: canned device/service/chars, scripted notification frames |
| `src/pak/bt/mailbox.ts` | new | SAB layout, seq handshake, `Atomics.wait` loops + no-SAB fallback policy |
| `src/pak/bt/agent.ts` | new | main-thread agent: registry, claims, Web Bluetooth calls, ring writer, grant/event routing |
| `src/pak/bt/webbt.ts` | new (phase 4) | thin async wrapper over navigator.bluetooth used by agent |
| `src/pak/bluetooth.ts` | rewrite | struct layouts, ptr⇄id tables, all `env.pak_bt_*` handlers calling the bridge |
| `src/pak/runtime.ts` | modify | replace stub loop with real handlers wired via `ModuleOptions.bt` bridge; expose internal `alloc()` |
| `src/pak/pakWorker.ts` | modify | construct MailboxBridge from worker init message; grant/event queue + drain points |
| `src/pak/pakHost.ts` | modify | session setup messages (port/SAB transfer), teardown on terminate |
| `src/components/App.tsx` | modify (phase 4) | Connect button → `requestDevice()` with filters derived from manifest target (`deviceType`/company/products/optionalServices), forward grant to worker |
| `AGENTS.md` | modify (phase 6) | document architecture, limitations table |

## 6. Phases & verification

**Phase 1 — foundation (subset: context/adapters)**
types.ts, dummy.ts, DirectBridge, layouts, handle tables, env handlers.
✔ `npm run cli` still exits 0; new `npm run bttest` smoke script exercises
get_context/is_supported/get_adapter through the dummy backend.

**Phase 2 — mailbox plumbing**
mailbox.ts + agent skeleton + worker/host/App message wiring using the *dummy*
backend on the main thread (full transport exercised end-to-end without hardware).
✔ browser demo: Load → grant flow → device appears in `get_device(0)`.

**Phase 3 — socket-over-GATT + blocking read/write**
ring buffers, open/write/read/close; dummy scripted conversation replays the CMF
frame captures from nothing-buds/notes.md (CRC16-modbus checked).
✔ `npm run bttest` asserts a full `transaction()` round trip incl. battery parse;
manual check with `modules/nothing.wasm`.

**Phase 4 — real Web Bluetooth + UI**
webbt.ts + App gesture/filters; claims/arbitration (single-device exclusive).
✔ manual: CMF buds pair, widgets render, battery props update.

**Phase 5 — characteristics + events/callbacks**
remaining GATT ops, event drain, `set_device_callback` dispatch model.
✔ bttest covers blocking/non-blocking reads, watch timeout, CCCD write.

**Phase 6 — hardening + docs**
teardown hygiene, no-SAB degradation path, AGENTS.md, limitation table.

## 7. Open decisions (defaults chosen; revisit anytime)

- Ring buffer: **8 KB/socket** (CMF frames ≤ ~500 B).
- Blocking deadline: **10 s** default.
- `pak_bt_read` returns **bytes read** (linux-ish; nothing.c ignores the count).
- Same-device contention (future multi-worker): **busy error** — second session's
  connect fails with `PAK_ERR_NO_CONNECTION` until release; auto-release on close/
  terminate. Multi-worker plumbing deliberately deferred to phase 6 (session-id
  namespacing is already reflected in the design so retrofit is cheap).
