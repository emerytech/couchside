import { redirectLicenseLink } from '@/lib/licenseActivation';
import { isPairIntent } from '@/lib/pairLink';

// Expo applies this for both cold starts and links received by a running app.
export function redirectSystemPath({ path }: { path: string; initial: boolean }) {
  // DeepLinkHandler receives the original URL even when the router ignores it.
  // A second navigation to Setup races the tour and puts credentials in history.
  if (isPairIntent(path)) return null;
  return redirectLicenseLink(path, process.env.EXPO_PUBLIC_DIRECT === '1');
}
