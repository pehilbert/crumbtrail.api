import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Recipe, RecipeSchema } from './recipe.schema.js';
import { RecipeAuthorsService } from './recipe-authors.service.js';

/**
 * The Recipe model, and keeping recipes in step with their author. Separate
 * from RecipesModule, which depends on UsersModule, so UsersModule can use it.
 */
@Module({
  imports: [
    MongooseModule.forFeature([{ name: Recipe.name, schema: RecipeSchema }]),
  ],
  providers: [RecipeAuthorsService],
  exports: [RecipeAuthorsService, MongooseModule],
})
export class RecipeAuthorsModule {}
