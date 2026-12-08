import { h } from "preact";
import bluetooth from "@material-symbols/svg-400/sharp/bluetooth.svg?raw";
import camera from "@material-symbols/svg-400/sharp/camera.svg?raw";
import cameraVideo from "@material-symbols/svg-400/sharp/camera_video.svg?raw";
import carRepair from "@material-symbols/svg-400/sharp/car_repair.svg?raw";
import chair from "@material-symbols/svg-400/sharp/chair.svg?raw";
import deleteIcon from "@material-symbols/svg-400/sharp/delete.svg?raw";
import desk from "@material-symbols/svg-400/sharp/desk.svg?raw";
import devicesOther from "@material-symbols/svg-400/sharp/devices_other.svg?raw";
import directionsCar from "@material-symbols/svg-400/sharp/directions_car.svg?raw";
import dirtyLens from "@material-symbols/svg-400/sharp/dirty_lens.svg?raw";
import doorbell from "@material-symbols/svg-400/sharp/doorbell.svg?raw";
import drone from "@material-symbols/svg-400/sharp/drone.svg?raw";
import earbuds from "@material-symbols/svg-400/sharp/earbuds.svg?raw";
import eyeglasses from "@material-symbols/svg-400/sharp/eyeglasses.svg?raw";
import fitnessCenter from "@material-symbols/svg-400/sharp/fitness_center.svg?raw";
import gamepad from "@material-symbols/svg-400/sharp/gamepad.svg?raw";
import graphicEq from "@material-symbols/svg-400/sharp/graphic_eq.svg?raw";
import headphones from "@material-symbols/svg-400/sharp/headphones.svg?raw";
import home from "@material-symbols/svg-400/sharp/home.svg?raw";
import monitorHeart from "@material-symbols/svg-400/sharp/monitor_heart.svg?raw";
import navigation from "@material-symbols/svg-400/sharp/navigation.svg?raw";
import pedalBike from "@material-symbols/svg-400/sharp/pedal_bike.svg?raw";
import photoCamera from "@material-symbols/svg-400/sharp/photo_camera.svg?raw";
import print from "@material-symbols/svg-400/sharp/print.svg?raw";
import publicIcon from "@material-symbols/svg-400/sharp/public.svg?raw";
import scooter from "@material-symbols/svg-400/sharp/scooter.svg?raw";
import sdCard from "@material-symbols/svg-400/sharp/sd_card.svg?raw";
import settingsRemote from "@material-symbols/svg-400/sharp/settings_remote.svg?raw";
import speakerGroup from "@material-symbols/svg-400/sharp/speaker_group.svg?raw";
import toolsPowerDrill from "@material-symbols/svg-400/sharp/tools_power_drill.svg?raw";
import tv from "@material-symbols/svg-400/sharp/tv.svg?raw";
import twoWheeler from "@material-symbols/svg-400/sharp/two_wheeler.svg?raw";
import usb from "@material-symbols/svg-400/sharp/usb.svg?raw";
import videocam from "@material-symbols/svg-400/sharp/videocam.svg?raw";
import watch from "@material-symbols/svg-400/sharp/watch.svg?raw";
import wifi from "@material-symbols/svg-400/sharp/wifi.svg?raw";
import wifiTethering from "@material-symbols/svg-400/sharp/wifi_tethering.svg?raw";
import { PakTransport } from "../backend/libpak.js";

/** Device types mirror PAK_DEVICE_* from libpak/include/runtime.h. */
const DEVICE_ICONS: Record<string, string> = {
    "professional-camera": photoCamera,
    "action-camera": videocam,
    dashcam: cameraVideo,
    "generic-camera": camera,
    lens: dirtyLens,
    "wifi-sd-card": sdCard,
    doorbell,
    "generic-home-device": home,
    desk,
    "generic-furniture": chair,
    "3d-printer": print,
    headphones,
    earbuds,
    speakers: speakerGroup,
    "generic-audio": graphicEq,
    "smart-glasses": eyeglasses,
    "smart-tv": tv,
    smartwatch: watch,
    "generic-medical-wearable": monitorHeart,
    "generic-exercise-machine": fitnessCenter,
    "power-tool": toolsPowerDrill,
    "game-controller": gamepad,
    drone,
    "generic-remote-control": settingsRemote,
    scooter,
    bicycle: pedalBike,
    "generic-rideable": twoWheeler,
    "automotive-infotainment": navigation,
    "automotive-diagnostic": carRepair,
    "generic-automotive": directionsCar,
};

const TRANSPORT_ICONS: Record<number, string> = {
    [PakTransport.BLUETOOTH]: bluetooth,
    [PakTransport.USB]: usb,
    [PakTransport.USB_DEVICE_MODE]: usb,
    [PakTransport.WIFI_AP]: wifi,
    [PakTransport.HOST_WIFI_AP]: wifiTethering,
    [PakTransport.LOCAL_NETWORK_UDP]: publicIcon,
    [PakTransport.INTERNET]: publicIcon,
};

export function deviceIcon(deviceType?: string): string {
    return (deviceType && DEVICE_ICONS[deviceType]) || devicesOther;
}

function Icon({ svg, class: cls }: { svg: string; class?: string }) {
    return <span class={cls} aria-hidden="true" dangerouslySetInnerHTML={{ __html: svg }} />;
}

export function DeviceIcon({ deviceType, class: cls }: { deviceType?: string; class?: string }) {
    return <Icon svg={deviceIcon(deviceType)} class={cls} />;
}

export function TransportIcon({ transport, class: cls }: { transport: number; class?: string }) {
    return <Icon svg={TRANSPORT_ICONS[transport] ?? devicesOther} class={cls} />;
}

export function DeleteIcon({ class: cls }: { class?: string }) {
    return <Icon svg={deleteIcon} class={cls} />;
}
