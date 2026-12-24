import { DynamicModule, Module } from '@nestjs/common';
import { adapter, defineCapability } from '../capability';
import { LogMailAdapter } from './adapters/log/log-mail.adapter';
import { SmtpMailAdapter } from './adapters/smtp/smtp-mail.adapter';
import { MailHealthIndicator } from './mail.health';
import { MAIL, type MailAdapterName, type MailPort } from './mail.port';

/** Provides MAIL (MailPort), adapter chosen by MAIL_ADAPTER. */
@Module({})
export class MailModule {
  private static root?: DynamicModule;

  static forRoot(): DynamicModule {
    return (MailModule.root ??= defineCapability<MailPort, MailAdapterName>({
      module: MailModule,
      capability: 'mail',
      token: MAIL,
      selector: 'MAIL_ADAPTER',
      fallback: 'smtp',
      adapters: {
        smtp: adapter({
          create: (config) =>
            new SmtpMailAdapter({
              host: config.getOrThrow('SMTP_HOST'),
              port: Number(config.getOrThrow<number>('SMTP_PORT')),
              user: config.get<string>('SMTP_USER') || undefined,
              pass: config.get<string>('SMTP_PASS', ''),
              from: config.getOrThrow('SMTP_FROM'),
            }),
        }),
        // Nothing is sent, so there is nothing to time.
        log: adapter({ measured: false, create: () => new LogMailAdapter() }),
      },
      exports: [MailHealthIndicator],
    }));
  }
}
