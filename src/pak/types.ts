export interface BluetoothAddress {
  bytes: number[];
}

export interface BluetoothDeviceInfo {
  id: string;
  name?: string;
  address: BluetoothAddress;
  uuids: string[];
  class: number;
}

export interface PakWASM {
  init(): Promise<void>;
  scan(start: boolean): Promise<BluetoothDeviceInfo[]>;
  connect(address: BluetoothAddress): Promise<any>;
  disconnect(server: any): Promise<void>;
}

export interface RfcommSocket {
  read(): Promise<Uint8Array>;
  write(data: Uint8Array): Promise<void>;
  close(): Promise<void>;
}

export type PakStatus = 'ok' | 'error' | 'not_supported';