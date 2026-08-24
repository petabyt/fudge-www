import photoCamera from "@material-symbols/svg-400/sharp/photo_camera.svg?raw";
import videocam from "@material-symbols/svg-400/sharp/videocam.svg?raw";
import cameraVideo from "@material-symbols/svg-400/sharp/camera_video.svg?raw";
import camera from "@material-symbols/svg-400/sharp/camera.svg?raw";
import dirtyLens from "@material-symbols/svg-400/sharp/dirty_lens.svg?raw";
import sdCard from "@material-symbols/svg-400/sharp/sd_card.svg?raw";
import doorbell from "@material-symbols/svg-400/sharp/doorbell.svg?raw";
import home from "@material-symbols/svg-400/sharp/home.svg?raw";
import desk from "@material-symbols/svg-400/sharp/desk.svg?raw";
import chair from "@material-symbols/svg-400/sharp/chair.svg?raw";
import printer3d from "@material-symbols/svg-400/sharp/print.svg?raw";
import headphones from "@material-symbols/svg-400/sharp/headphones.svg?raw";
import earbuds from "@material-symbols/svg-400/sharp/earbuds.svg?raw";
import speakerGroup from "@material-symbols/svg-400/sharp/speaker_group.svg?raw";
import graphicEq from "@material-symbols/svg-400/sharp/graphic_eq.svg?raw";
import eyeglasses from "@material-symbols/svg-400/sharp/eyeglasses.svg?raw";
import tv from "@material-symbols/svg-400/sharp/tv.svg?raw";
import watch from "@material-symbols/svg-400/sharp/watch.svg?raw";
import monitorHeart from "@material-symbols/svg-400/sharp/monitor_heart.svg?raw";
import fitnessCenter from "@material-symbols/svg-400/sharp/fitness_center.svg?raw";
import toolsPowerDrill from "@material-symbols/svg-400/sharp/tools_power_drill.svg?raw";
import gamepad from "@material-symbols/svg-400/sharp/gamepad.svg?raw";
import drone from "@material-symbols/svg-400/sharp/drone.svg?raw";
import settingsRemote from "@material-symbols/svg-400/sharp/settings_remote.svg?raw";
import scooter from "@material-symbols/svg-400/sharp/scooter.svg?raw";
import pedalBike from "@material-symbols/svg-400/sharp/pedal_bike.svg?raw";
import twoWheeler from "@material-symbols/svg-400/sharp/two_wheeler.svg?raw";
import navigation from "@material-symbols/svg-400/sharp/navigation.svg?raw";
import carRepair from "@material-symbols/svg-400/sharp/car_repair.svg?raw";
import directionsCar from "@material-symbols/svg-400/sharp/directions_car.svg?raw";
import devicesOther from "@material-symbols/svg-400/sharp/devices_other.svg?raw";

export const deviceIcons: Record<string, string> = {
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
    "3d-printer": printer3d,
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

export const fallbackDeviceIcon: string = devicesOther;

export function getDeviceIcon(deviceType: string | undefined): string {
    return (deviceType && deviceIcons[deviceType]) || fallbackDeviceIcon;
}
