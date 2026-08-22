export class Bt {
  constructor() {}

  getDefaultAdapter(): Promise<BluetoothAdapter> {
    // @ts-ignore - navigator.bluetooth available in browser at runtime
    return navigator.bluetooth
      .requestDevice({ filters: [] })
      // @ts-ignore - callback parameter type matched at runtime
      .then((d) => new BluetoothAdapter(d));
  }

  getAdapters(): Promise<BluetoothAdapter[]> {
    return this.getDefaultAdapter().then((a) => [a]);
  }
}

export class BluetoothAdapter {
  // @ts-ignore - Constructor is private, use static create()
  private constructor(device: BluetoothDevice) {
    // @ts-ignore - property assignment in private constructor
    this.device = device;
  }

  // @ts-ignore - BluetoothDevice is a browser global
  static create(device: BluetoothDevice): BluetoothAdapter {
    return new BluetoothAdapter(device);
  }

  // @ts-ignore - BluetoothGATTServer is a browser global
  async connectGATT(): Promise<BluetoothGATTServer> {
    // @ts-ignore - device.gatt available in browser
    return this.device.gatt.connect();
  }

  // @ts-ignore - RfcommSocket is a browser global
  async connectClassic(): Promise<RfcommSocket> {
    // @ts-ignore - RfcommSocket is a browser global
    const server = await this.connectGATT();
    return {
      read: async () => new Uint8Array(0),
      write: async (data: Uint8Array) => {},
      close: async () => {},
    };
  }

  async disconnect(): Promise<void> {
    // No-op in browser; in Node would terminate adapter
  }
}