---
title: Digital Lock Transparency
layout: ../layouts/Page.astro
---

List of digital locks employed in gadgets and hardware
### 70mai Dashcams
- Proprietary handshake: Requires combining a byte array with a magic string and returning md5sum of it
- 70mai can argue this is a digital lock that effectively controls access to the WiFi interface in the firmware
- Chinese programmer implemented the handshake: https://github.com/XuZhen86/70MaiM300Toolbox
### Nikon Mirrorless cameras
- Bluetooth smartphone pairing protocol (used with mobile app) has an advanced 4 stage handshake procedure involving salt values and a key stored in the client, as well as custom scrambling algorithms
### Anker Power Banks
- BLE Handshake that establishes encrypted communication with the device serial number and a static encryption key
- Anker can argue this is a digital lock that effectively controls access to their Bluetooth interface
- Handshake was reverse-engineered and implemented in Javascript by atc1441: https://github.com/atc1441/Anker_Prime_BLE_hacking
### Xiaomi/Mi bands and watches
- Xiaomi-made devices require an account to be paired with the official vendor apps[^1]
- A device-specific key is retrieved from Xiaomi's servers when the account is created
- This key must be send to the Xiaomi device during the handshake process in order to pair with it
- This device-specific key can be extracted and used with [Gadgetbridge](https://gadgetbridge.org/). Not sure if this is a DMCA violation
### Nothing CMF watches
- Same situation as Xiaomi
### Fossil watches
- Same situation as Xiaomi
### JLab
- Proprietary handshake requiring 2 cryptographic challenges to be solved

---

[^1]: https://gadgetbridge.org/basics/pairing/huami-xiaomi-server/
