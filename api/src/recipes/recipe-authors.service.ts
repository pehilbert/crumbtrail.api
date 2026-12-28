import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Recipe } from './recipe.schema.js';

@Injectable()
export class RecipeAuthorsService {
  constructor(
    @InjectModel(Recipe.name) private readonly recipeModel: Model<Recipe>,
  ) {}

  /** Copies an author's `active` flag to their recipes. Call it whenever the flag changes. */
  async setActive(authorId: string, authorActive: boolean): Promise<void> {
    await this.recipeModel.updateMany({ authorId }, { $set: { authorActive } });
  }
}
