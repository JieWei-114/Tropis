import { useTranslation } from 'react-i18next';
import { Section } from '../../../components/Page';

/**
 * STACK FEATURE — "Built with": the frameworks, libraries, and languages the
 * app is built on. Unlike the service list, these have no status or console —
 * they're the tech the code itself uses.
 */
const GROUPS: { key: string; items: string[] }[] = [
  { key: 'languages', items: ['TypeScript', 'Rust', 'Java'] },
  {
    key: 'backend',
    items: [
      'NestJS',
      'Connect RPC',
      'gRPC',
      'Protobuf (buf)',
      'BullMQ',
      'Socket.io',
      'OpenTelemetry',
      'Pino',
      'Passport (OAuth)',
      'CQRS',
    ],
  },
  {
    key: 'frontend',
    items: [
      'React',
      'Next.js',
      'Vite',
      'TanStack Query',
      'Zustand',
      'Tailwind CSS',
      'i18next',
      'Tauri',
    ],
  },
  { key: 'platform', items: ['Docker', 'Kubernetes', 'Helm', 'Argo CD'] },
];

export function TechStack() {
  const { t } = useTranslation();
  return (
    <Section
      layout="side"
      title={t('stack.builtWith')}
      intro={t('stack.builtWithAbout')}
    >
      <dl className="flex flex-col gap-3 text-ui">
        {GROUPS.map((group) => (
          <div
            key={group.key}
            className="grid grid-cols-[6rem_minmax(0,1fr)] gap-4 max-md:grid-cols-1 max-md:gap-0.5"
          >
            <dt className="text-muted">{t(`stack.groups.${group.key}`)}</dt>
            <dd className="text-body">{group.items.join(', ')}</dd>
          </div>
        ))}
      </dl>
    </Section>
  );
}
