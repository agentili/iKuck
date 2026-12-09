import { Clock, ShoppingBasket, Users } from 'lucide-react';
import { Link } from 'react-router-dom';
import { getIngredient } from '@ikuck/shared/ingredients';
import { getRecipeMetadata } from '../../domain/recipeMetadata';
import type { RecipeCategory, RecipeSuggestion } from '../../domain/types';
import RecipeNutritionSummary from '../diet/RecipeNutritionSummary';
import RecipeImage from './RecipeImage';

const CATEGORY_LABELS: Record<RecipeCategory, string> = {
  meat: 'Carne',
  fish: 'Pesce',
  eggs: 'Uova',
  legumes: 'Legumi',
  vegetables: 'Verdure',
  diary: 'Dal diario',
};

interface LocalRecipeCardProps {
  suggestion: RecipeSuggestion;
  missingIngredientInShoppingList?: boolean;
  onAddMissingIngredient?: (suggestion: RecipeSuggestion) => void;
}

export default function LocalRecipeCard({ suggestion, missingIngredientInShoppingList = false, onAddMissingIngredient }: LocalRecipeCardProps) {
  const missingId = suggestion.missingIngredientIds[0];
  const missingLabel = missingId ? getIngredient(missingId)?.label ?? suggestion.recipe.ingredients.find((item) => item.ingredientId === missingId)?.name ?? missingId : null;
  const metadata = getRecipeMetadata(suggestion.recipe.id);
  const categoryLabel = suggestion.recipe.category === 'diary' ? 'Dal diario' : CATEGORY_LABELS[suggestion.recipe.category];
  const detailHref = suggestion.recipe.diary === undefined
    ? `/recipes/${suggestion.recipe.id}`
    : `/recipes/${encodeURIComponent(suggestion.recipe.diary.savedRecipeId)}?scope=${encodeURIComponent(suggestion.recipe.diary.scope)}`;
  const availability = missingLabel ? 'one-missing' : 'ready';
  const titleId = `recipe-title-${suggestion.recipe.id}`;

  return (
    <article aria-labelledby={titleId} data-availability={availability} className={missingLabel ? 'ik-recipe-card flex flex-col rounded-[var(--ik-radius-panel)] border-2 border-[var(--ik-accent-border)] bg-[var(--ik-surface)] p-5' : 'ik-recipe-card flex flex-col rounded-[var(--ik-radius-panel)] border-2 border-[var(--ik-border-strong)] bg-[var(--ik-surface)] p-5'}>
      <RecipeImage recipeId={suggestion.recipe.id} recipeTitle={suggestion.recipe.title} />
      <p className={missingLabel ? 'mb-4 flex items-center gap-2 font-semibold text-[var(--ik-warn-ink)]' : 'mb-4 font-semibold text-[var(--ik-basil-dark)]'}>
        {missingLabel ? <ShoppingBasket size={18} aria-hidden="true" /> : null}
        {missingLabel ? `Ti manca solo: ${missingLabel}` : suggestion.quantityWarnings.length > 0 ? 'Verifica le quantità' : 'Hai tutto'}
      </p>
      <h3 id={titleId} className="text-xl font-bold leading-tight text-[var(--ik-ink)]">{suggestion.recipe.title}</h3>
      <p className="mt-2 flex-1 leading-relaxed text-[var(--ik-ink-muted)]">{suggestion.recipe.description}</p>
      {metadata !== undefined && <RecipeNutritionSummary nutrition={metadata.nutrition} />}
      {suggestion.quantityWarnings.length > 0 && (
        <p className="mt-3 rounded-xl bg-[var(--ik-yolk-soft)] px-3 py-2 text-sm font-semibold text-[var(--ik-warn-ink)]">
          La quantità potrebbe non bastare per: {suggestion.quantityWarnings.map((id) => getIngredient(id)?.label ?? id).join(', ')}.
        </p>
      )}
      <dl className="mt-5 flex items-center gap-4 text-sm text-[var(--ik-ink-muted)]">
        <div className="flex items-center gap-1.5">
          <dt className="sr-only">Tempo</dt>
          <Clock size={17} aria-hidden="true" />
          <dd>{suggestion.recipe.durationMinutes === null ? 'Tempo non indicato' : `${suggestion.recipe.durationMinutes} min`}</dd>
        </div>
        <div className="flex items-center gap-1.5">
          <dt className="sr-only">Porzioni</dt>
          <Users size={17} aria-hidden="true" />
          <dd>{suggestion.recipe.servings === null ? 'Porzioni non indicate' : `${suggestion.recipe.servings} porzioni`}</dd>
        </div>
        <div>
          <dt className="sr-only">Categoria</dt>
          <dd>{categoryLabel}</dd>
        </div>
      </dl>
      <div className="mt-5 flex flex-wrap gap-2">
        {missingLabel && onAddMissingIngredient !== undefined && (
          missingIngredientInShoppingList ? (
            <Link to="/shopping-list" aria-label="Apri lista della spesa" className="inline-flex min-h-11 flex-1 items-center justify-center rounded-xl bg-[var(--ik-yolk-soft)] px-4 py-2 font-bold text-[var(--ik-on-yolk)] hover:bg-[var(--ik-yolk-hover)]">
              Già nella lista · Apri lista
            </Link>
          ) : (
            <button type="button" onClick={() => onAddMissingIngredient(suggestion)} aria-label={`Aggiungi ${missingLabel} alla lista della spesa`} className="inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-xl bg-[var(--ik-yolk)] px-4 py-2 font-bold text-[var(--ik-on-yolk)] hover:bg-[var(--ik-yolk-hover)]">
              <ShoppingBasket size={18} aria-hidden="true" />
              Aggiungi alla lista
            </button>
          )
        )}
        <Link to={detailHref} aria-label={`Apri ${suggestion.recipe.title}`} className="inline-flex min-h-11 flex-1 items-center justify-center rounded-full border border-[var(--ik-border-strong)] px-4 py-2 font-semibold text-[var(--ik-ink)] hover:border-[var(--ik-ink)] hover:bg-[var(--ik-ink)] hover:text-[var(--ik-porcelain)]">
          Apri ricetta
        </Link>
      </div>
    </article>
  );
}
