import { Module } from '@nestjs/common';
import { FlagsModule } from '../../infrastructure/flags/flags.module';
import { SearchModule } from '../../infrastructure/search/search.module';
import { VectorModule } from '../../infrastructure/vector/vector.module';
import { UserSearchService } from './services/user-search.service';
import { UserSimilarityService } from './services/user-similarity.service';
import { UserModule } from '../user/user.module';

/**
 * The user directory: search and similarity over read models of the user
 * store (the `users` search index, the `user-profile` vectors), for the
 * roles that serve or project them. Reads users through UserService.
 */
@Module({
  imports: [
    UserModule,
    FlagsModule.forRoot(),
    SearchModule.forRoot(),
    VectorModule.forRoot(),
  ],
  providers: [UserSearchService, UserSimilarityService],
  exports: [UserSearchService, UserSimilarityService],
})
export class UserDirectoryModule {}
