import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { UsersModule } from '../users/users.module.js';
import { Journal, JournalSchema } from './journal.schema.js';
import { JournalsController } from './journals.controller.js';
import { JournalsService } from './journals.service.js';
import { RecipeAuthorsModule } from './recipe-authors.module.js';
import { RecipeSearchService } from './recipe-search.service.js';
import { RecipesController } from './recipes.controller.js';
import { RecipesService } from './recipes.service.js';

/** Recipes and their journal entries, which only exist as part of a recipe. */
@Module({
  imports: [
    MongooseModule.forFeature([{ name: Journal.name, schema: JournalSchema }]),
    RecipeAuthorsModule,
    UsersModule,
  ],
  controllers: [RecipesController, JournalsController],
  providers: [RecipesService, RecipeSearchService, JournalsService],
})
export class RecipesModule {}
