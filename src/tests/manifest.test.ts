import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
    bleOptionalManufacturerData,
    bleOptionalServices,
    blePickerFilters,
    bondRequiredUuids,
    filterServiceUuids,
    groupChoices,
    mfrBlob,
    mfrEntriesFromAdvertisement,
    radioForFilter,
    webDemoChoice,
    webDemoTransport,
    type PakModuleManifest,
    type PakTarget,
    type TargetGroup,
} from "../backend/manifest.js";
import { PakTransport } from "../backend/libpak.js";

function group(
    members: { id: string; name: string; type?: string; target: PakTarget }[]
): TargetGroup {
    return {
        company: members[0]?.target.company ?? "X",
        deviceType: members[0]?.target.deviceType ?? "device",
        members: members.map((m, index) => ({
            manifest: {
                id: m.id,
                name: m.name,
                moduleType: m.type ?? "so",
            } as PakModuleManifest,
            target: m.target,
            index,
        })),
    };
}

describe("groupChoices", () => {
    it("omits JS modules so viofo-like groups have no cards", () => {
        const g = group([
            {
                id: "viofo",
                name: "viofo",
                type: "js",
                target: {
                    deviceType: "dashcam",
                    company: "Viofo",
                    wifiFilter: { ssidPattern: "VIOFO-.*" },
                },
            },
        ]);
        assert.equal(groupChoices(g).length, 0);
    });

    it("skips to one bare transport when a wasm module has no options", () => {
        const g = group([
            {
                id: "nothing",
                name: "Nothing CMF devices",
                target: {
                    deviceType: "earbuds",
                    company: "Nothing",
                    bluetoothFilters: [{ classic: true }],
                },
            },
        ]);
        const choices = groupChoices(g);
        assert.equal(choices.length, 1);
        assert.equal(choices[0].transport, PakTransport.BLUETOOTH);
        assert.equal(choices[0].option, undefined);
    });

    it("lists each setup option instead of the bare transport", () => {
        const g = group([
            {
                id: "dummy",
                name: "dummymod",
                target: {
                    deviceType: "game-controller",
                    company: "Dummy",
                    setupOptions: [
                        { name: "camera", title: "Camera", transport: PakTransport.WIFI_AP },
                        { name: "slow", title: "Slow camera", transport: PakTransport.WIFI_AP },
                        { name: "tethered", title: "Tethered camera", transport: PakTransport.USB },
                    ],
                },
            },
        ]);
        const choices = groupChoices(g);
        assert.deepEqual(
            choices.map((c) => c.option?.name),
            ["camera", "slow", "tethered"]
        );
    });

    it("shows the same transport twice when two modules implement it", () => {
        const g = group([
            {
                id: "furble",
                name: "furble",
                target: {
                    deviceType: "professional-camera",
                    company: "Fujifilm",
                    bluetoothFilters: [{ serviceUuids: ["117c4142-edd4-4c77-8696-dd18eebb770a"] }],
                },
            },
            {
                id: "libfuji",
                name: "libfuji",
                target: {
                    deviceType: "professional-camera",
                    company: "Fujifilm",
                    bluetoothFilters: [{ serviceUuids: ["117c4142-edd4-4c77-8696-dd18eebb770a"] }],
                    wifiFilter: { ssidPattern: "FUJIFILM-.*" },
                },
            },
        ]);
        const choices = groupChoices(g);
        assert.deepEqual(
            choices.map((c) => [c.member.manifest.id, c.transport]),
            [
                ["furble", PakTransport.BLUETOOTH],
                ["libfuji", PakTransport.BLUETOOTH],
                ["libfuji", PakTransport.WIFI_AP],
            ]
        );
    });

    it("collects rfcommUuids into the classic service uuid pool", () => {
        const RFCOMM = "aeac4a03-dff5-498f-843a-34487cf133eb";
        const filters = [{ rfcommUuids: [RFCOMM], classic: true }];
        assert.deepEqual(filterServiceUuids(filters), [RFCOMM]);
        assert.equal(
            radioForFilter({
                serviceUuids: filterServiceUuids(filters),
                classic: true,
                hasBle: true,
                hasSerial: true,
            }),
            "classic"
        );
    });
});

describe("blePickerFilters", () => {
    it("expands service uuids into one OR filter per uuid", () => {
        assert.deepEqual(
            blePickerFilters([
                {
                    serviceUuids: [
                        "117c4142-edd4-4c77-8696-dd18eebb770a",
                        "af854c2e-b214-458e-97e2-912c4ecf2cb8",
                    ],
                },
            ]),
            [
                { services: ["117c4142-edd4-4c77-8696-dd18eebb770a"] },
                { services: ["af854c2e-b214-458e-97e2-912c4ecf2cb8"] },
            ]
        );
    });

    it("maps sony mfgData to companyIdentifier with prefix after the cid", () => {
        assert.deepEqual(
            blePickerFilters([
                { mfgData: "0x2d,0x01,0x03,0x00", mfgDataMask: "0xff,0xff,0xff,0xff" },
            ]),
            [
                {
                    manufacturerData: [
                        {
                            companyIdentifier: 0x012d,
                            dataPrefix: new Uint8Array([0x03, 0x00]),
                            mask: new Uint8Array([0xff, 0xff]),
                        },
                    ],
                },
            ]
        );
    });

    it("defaults the mfr mask to exact match", () => {
        const f = blePickerFilters([{ mfgData: "0x2d,0x01,0x03" }]);
        assert.deepEqual(f[0].manufacturerData?.[0].mask, new Uint8Array([0xff]));
    });

    it("maps a plain name pattern to a namePrefix filter", () => {
        assert.deepEqual(blePickerFilters([{ namePattern: "GR*" }]), [
            { namePrefix: "GR" },
        ]);
    });

    it("skips classic (serial) filters", () => {
        assert.deepEqual(
            blePickerFilters([
                { classic: true, serviceUuids: ["00001101-0000-1000-8000-00805f9b34fb"] },
            ]),
            []
        );
    });
});

describe("bleOptionalServices", () => {
    it("unions filter uuids with gatt-only services, normalized", () => {
        assert.deepEqual(
            bleOptionalServices(
                [{ serviceUuids: ["0000DE00-3DD4-4255-8D62-6DC7B9BD5561"] }],
                [
                    "0000de00-3dd4-4255-8d62-6dc7b9bd5561",
                    "8000ff00-ff00-ffff-ffff-ffffffffffff",
                ]
            ),
            [
                "0000de00-3dd4-4255-8d62-6dc7b9bd5561",
                "8000ff00-ff00-ffff-ffff-ffffffffffff",
            ]
        );
    });
});

describe("bleOptionalManufacturerData", () => {
    it("collects sony's company id from mfgData filters", () => {
        assert.deepEqual(
            bleOptionalManufacturerData([
                { mfgData: "0x2d,0x01,0x03,0x00", mfgDataMask: "0xff,0xff,0xff,0xff" },
            ]),
            [0x012d]
        );
    });

    it("dedupes and ignores service/name filters", () => {
        assert.deepEqual(
            bleOptionalManufacturerData([
                { serviceUuids: ["180f"], namePattern: "GR*" },
                { mfgData: "0xd8,0x04" },
                { mfgData: "0xd8,0x04,0x02,0x01" },
            ]),
            [0x04d8]
        );
    });
});

describe("webDemo gating", () => {
    it("blocks transports the web runtime has no radio for", () => {
        assert.equal(webDemoTransport(PakTransport.BLUETOOTH), true);
        assert.equal(webDemoTransport(PakTransport.USB), false);
        assert.equal(webDemoTransport(PakTransport.WIFI_AP), false);
        assert.equal(webDemoTransport(PakTransport.USB_DEVICE_MODE), false);
        assert.equal(webDemoTransport(PakTransport.HOST_WIFI_AP), false);
        assert.equal(webDemoTransport(PakTransport.LOCAL_NETWORK_UDP), false);
    });

    it("blocks USB for real modules but dummymod bypasses everything", () => {
        const libfuji = { id: "libfuji", moduleType: "so" } as PakModuleManifest;
        const dummy = { id: "dummy", moduleType: "so" } as PakModuleManifest;
        assert.equal(webDemoChoice(libfuji, PakTransport.USB), false);
        assert.equal(webDemoChoice(libfuji, PakTransport.BLUETOOTH), true);
        assert.equal(webDemoChoice(dummy, PakTransport.USB), true);
        assert.equal(webDemoChoice(dummy, PakTransport.WIFI_AP), true);
    });
});

describe("furble.json contract", () => {
    const FURBLE = JSON.parse(
        readFileSync(new URL("../../modules/furble.json", import.meta.url), "utf8")
    );
    const byCompany = Object.fromEntries(
        FURBLE.targets.map((t: PakTarget) => [t.company, t])
    );

    it("marks mfr-dependent targets for the BlueZ dump dialog", () => {
        assert.equal(byCompany.Fujifilm.requiresFullMfgData, true);
        assert.equal(byCompany.Sony.requiresFullMfgData, true);
        assert.equal(byCompany.Nikon.requiresFullMfgData, undefined);
        assert.equal(byCompany.Ricoh.requiresFullMfgData, undefined);
        assert.equal(byCompany.Canon.requiresFullMfgData, undefined);
    });

    it("pairs each Fuji service filter with the Fuji cid", () => {
        assert.ok(
            byCompany.Fujifilm.bluetoothFilters.every(
                (f: any) =>
                    f.serviceUuids?.length === 1 &&
                    f.mfgData === "0xd8,0x04" &&
                    f.mfgDataMask === "0xff,0xff"
            )
        );
    });

    it("flags only the Secure service filter as bond-requiring", () => {
        const flagged = byCompany.Fujifilm.bluetoothFilters.filter(
            (f: any) => f.requiresBond
        );
        assert.deepEqual(
            flagged.map((f: any) => f.serviceUuids?.[0]),
            ["a9d2b304-e8d6-4902-8336-352b772d7597"]
        );
        assert.deepEqual(bondRequiredUuids(byCompany.Fujifilm.bluetoothFilters), [
            "a9d2b304-e8d6-4902-8336-352b772d7597",
        ]);
    });
});

describe("mfr entries", () => {
    it("packs the company id little-endian ahead of the payload", () => {
        assert.deepEqual(
            mfrBlob({ companyId: 0x04d8, bytes: new Uint8Array([0x02, 1, 2, 3, 4]) }),
            new Uint8Array([0xd8, 0x04, 0x02, 1, 2, 3, 4])
        );
    });

    it("parses advertisement data and drops empty payloads", () => {
        const map = new Map<number, DataView>([
            [0x04d8, new DataView(new Uint8Array([0x02, 1, 2, 3, 4]).buffer)],
            [0x0399, new DataView(new Uint8Array([]).buffer)],
        ]);
        assert.deepEqual(mfrEntriesFromAdvertisement(map), [
            { companyId: 0x04d8, bytes: new Uint8Array([0x02, 1, 2, 3, 4]) },
        ]);
    });
});
