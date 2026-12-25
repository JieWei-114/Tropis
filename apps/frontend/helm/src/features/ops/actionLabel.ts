import type { TFunction } from 'i18next';

/**
 * An audited action in words; one without words yet is shown as recorded. A
 * dot in a key would make i18next look a level deeper.
 */
export const actionLabel = (t: TFunction, action: string): string =>
  t(`ops.audit.actions.${action.replace(/\W/g, '_')}`, {
    defaultValue: action,
  });
