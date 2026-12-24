import { useEffect, useEffectEvent } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { onBackButton } from '../lib/native';
import { homeOf, knownPermissions } from './preload';

/**
 * Makes Android's back gesture / button navigate the SPA instead of killing
 * the app.
 *
 * Android's back gesture is routed through the `@capacitor/app` plugin; with no
 * listener registered the default Activity behaviour applies and the activity
 * finishes, closing the app instead of navigating back a route.
 *
 * At the root route there is nothing to go back to, so the app exits — which
 * is what Android users expect there.
 *
 * No-op on the web and in the desktop shell: nothing is registered, and the
 * browser keeps its own history behaviour.
 */
export function useNativeBackButton(): void {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  // An effect event reads the route when the gesture comes, so moving between
  // routes keeps the one listener: registering is asynchronous, and a gesture
  // in the gap between two listeners would close the app.
  const goBack = useEffectEvent((canGoBack: boolean, exitApp: () => void) => {
    const atRoot = pathname === '/' || pathname === homeOf(knownPermissions());
    if (canGoBack && !atRoot) void navigate(-1);
    else exitApp();
  });
  useEffect(
    () => onBackButton(({ canGoBack, exitApp }) => goBack(canGoBack, exitApp)),
    [],
  );
}
