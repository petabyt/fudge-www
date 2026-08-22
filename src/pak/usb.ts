export class USBDevice {
  // @ts-ignore - private constructor accessible via static request()
  private device: USBDevice;

  private constructor(device: USBDevice) {
    // @ts-ignore - property assignment in private constructor
    this.device = device;
  }

  static async request(): Promise<USBDevice> {
    // @ts-ignore - navigator.usb available in browser at runtime
    const devices = await navigator.usb.requestDevice({ filters: [] });
    // @ts-ignore - USBDevice constructor
    return new USBDevice(devices);
  }

  async claimInterface(interfaceIndex: number): Promise<void> {
    // @ts-ignore - USBDevice.configuration available in browser at runtime
    await this.device.claimInterface(
      // @ts-ignore - USBDevice.configuration.interfaces available in browser at runtime
      this.device.configuration.interfaces[interfaceIndex]
    );
  }

  async releaseInterface(interfaceIndex: number): Promise<void> {
    // @ts-ignore - USBDevice.configuration available in browser at runtime
    await this.device.releaseInterface(
      // @ts-ignore - USBDevice.configuration.interfaces available in browser at runtime
      this.device.configuration.interfaces[interfaceIndex]
    );
  }

  async transferOut(
    endpointAddress: number,
    data: Uint8Array
  ): Promise<void> {
    // @ts-ignore - USBDevice.transferOut available in browser at runtime
    await this.device.transferOut(endpointAddress, data);
  }

  async transferIn(
    endpointAddress: number,
    length: number
  ): Promise<Uint8Array> {
    // @ts-ignore - USBDevice.transferIn available in browser at runtime
    const result = await this.device.transferIn(endpointAddress, length);
    // @ts-ignore - .data property on transfer result
    return result.data;
  }
}