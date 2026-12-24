import { useState } from 'react';
import { installUpdate } from '../../lib/native';

/** Installing the desktop app's update: it ends in a restart, or says why not. */
export function useInstall() {
  const [state, setState] = useState<'idle' | 'installing' | 'none' | 'failed'>(
    'idle',
  );
  const install = async () => {
    setState('installing');
    try {
      if (!(await installUpdate())) setState('none');
    } catch {
      setState('failed');
    }
  };
  return { state, install };
}
