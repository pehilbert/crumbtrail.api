import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Recipe, RecipeSchema } from './recipe.schema.js';
import { RecipeAuthorsService } from './recipe-authors.service.js';
import { SharedRecipesService } from './shared-recipes.service.js';

/**
 * The Recipe model, keeping recipes in step with their author, and reading what
 * authors share. Separate from RecipesModule, which depends on UsersModule, so
 * UsersModule can use it.
 */
@Module({
  imports: [
    MongooseModule.forFeature([{ name: Recipe.name, schema: RecipeSchema }]),
  ],
  providers: [RecipeAuthorsService, SharedRecipesService],
  exports: [RecipeAuthorsService, SharedRecipesService, MongooseModule],
})
export class RecipeAuthorsModule {}
