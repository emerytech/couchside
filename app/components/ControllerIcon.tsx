import { Image } from 'react-native';
import type { ControllerRow } from '@/lib/controllerOrder';

// Editable artwork lives in scripts/controller-icons. Static imports let Metro
// include the transparent rasters on native and web without an SVG dependency.
const icons = {
  portal: require('@/assets/images/controllers/deck.png'),
  steam: require('@/assets/images/controllers/steam.png'),
  xbox: require('@/assets/images/controllers/xbox.png'),
  other: require('@/assets/images/controllers/gamepad.png'),
};

type Props = { kind: ControllerRow['kind']; size?: number };

export default function ControllerIcon({ kind, size = 46 }: Props) {
  return (
    <Image
      source={icons[kind]}
      accessible={false}
      resizeMode="contain"
      style={{ width: size, height: size * 36 / 46 }}
    />
  );
}
