/** Client-side `pak:runtime` / `pak:bt` stubs. Served as /jsapi.js and
 *  mapped via the /app/ import map so pasted modules can import them. */

export interface FileHandle {
    index: number;
}

export interface FileMetadata {
    filename: string;
    mimeType: string;
}

export interface BaseWidget {
    name: string;
    title: string;
}

export type WidgetTypeProps =
    | { type: "button" }
    | { type: "bool"; value: boolean }
    | { type: "slider"; value: number; min: number; max: number };

export type Widget = BaseWidget & WidgetTypeProps;

export interface WiFiAdapter {
    readonly name: string;
}

export class Module {
    onTryConnectWiFi(_adapter: WiFiAdapter, _saved: ArrayBuffer, _job: number): void {}
    onFindConnection(_job: number): void {}
    onDisconnect(): void {}
    onSwitchScreen(_oldScreen: number, _newScreen: number, _job: number): void {}
    onRequestFileThumbnail(_job: number, _handle: FileHandle): void {}
    onRequestFileMetadata(_job: number, _handle: FileHandle): void {}
    onRequestFileContents(_job: number, _handle: FileHandle): void {}
    onIdleTick(_sinceLastTick: number): void {}

    static exported: Module | null = null;
    static export(mod: Module): void {
        Module.exported = mod;
    }

    setProgressBar(_job: number, _n: number): void {}
    debugLog(_value: string): void {}
    globalLog(_value: string): void {}
    setProperty(_key: string, _value: string | number): void {}
    setScreenSupported(_screen: number, _v: boolean): void {}
    addWidget(_widget: Widget): void {}
    addFileMetadata(_handle: FileHandle, _md: FileMetadata): void {}
}

export class Bluetooth {
    getDefaultAdapter(): BluetoothAdapter {
        throw new Error("pak:bt stub");
    }
    getAdapters(): BluetoothAdapter[] {
        return [];
    }
}

export class BluetoothAdapter {
    getDevices(): BluetoothDevice[] {
        return [];
    }
}

export class BluetoothDevice {
    name = "";
    macAddress = "";
    isClassic(): boolean {
        return false;
    }
    isConnected(): boolean {
        return false;
    }
    isBonded(): boolean {
        return false;
    }
    async connect(): Promise<void> {
        throw new Error("pak:bt stub");
    }
    async disconnect(): Promise<void> {
        throw new Error("pak:bt stub");
    }
    async createBond(): Promise<void> {
        throw new Error("pak:bt stub");
    }
    getManufacturerData(_index: number): ArrayBuffer {
        return new ArrayBuffer(0);
    }
    connectToServiceChannel(_uuid: string): BluetoothSocket {
        throw new Error("pak:bt stub");
    }
    getGattServices(): GattService[] {
        return [];
    }
    getGattService(_uuid: string): GattService {
        throw new Error("pak:bt stub");
    }
}

export class BluetoothSocket {
    read(_length: number, _buffer: ArrayBuffer): number {
        return 0;
    }
    write(_length: number, _buffer: ArrayBuffer): number {
        return 0;
    }
    close(): void {}
}

export class GattService {
    uuid = "";
    getCharacteristics(): GattCharacteristic[] {
        return [];
    }
    getCharacteristic(_uuid: string): GattCharacteristic {
        throw new Error("pak:bt stub");
    }
}

export class GattCharacteristic {
    uuid = "";
    getDescriptors(): GattDescriptor[] {
        return [];
    }
    getDescriptor(_uuid: string): GattDescriptor {
        throw new Error("pak:bt stub");
    }
    async getValue(): Promise<ArrayBuffer> {
        return new ArrayBuffer(0);
    }
    async setValue(_data: ArrayBuffer): Promise<void> {}
}

export class GattDescriptor {
    uuid = "";
}
