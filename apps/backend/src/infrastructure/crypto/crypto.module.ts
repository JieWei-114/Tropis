import { DynamicModule, Module } from '@nestjs/common';
import { LocalPasswordHasher } from './adapters/local/local-password-hasher.adapter';
import { PASSWORD_HASHER } from './password-hasher.port';

/**
 * The application's cryptography behind ports, so business code names what
 * it needs (hash a password) and never an algorithm or a library.
 */
@Module({})
export class CryptoModule {
  private static root?: DynamicModule;

  static forRoot(): DynamicModule {
    return (CryptoModule.root ??= {
      module: CryptoModule,
      providers: [{ provide: PASSWORD_HASHER, useClass: LocalPasswordHasher }],
      exports: [PASSWORD_HASHER],
    });
  }
}
