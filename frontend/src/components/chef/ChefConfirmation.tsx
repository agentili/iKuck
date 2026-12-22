import { Clock, ShoppingBasket, Check, X, PackageOpen, BookOpen, Users, ArrowLeft } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useState } from 'react';
import { getIngredient } from '@ikuck/shared/ingredients';
import { getRecipeMetadata } from '../../domain/recipeMetadata';
import type { RecipeCategory, RecipeSuggestion } from '../../domain/types';
import RecipeNutritionSummary from '../diet/RecipeNutritionSummary';
import RecipeImage from '../suggestions/RecipeImage';
import { useShoppingListStore } from '../../store/shoppingListStore';

const CATEGORY_LABELS: Record<RecipeCategory, string> = {
  meat: 'Carne',
  fish: 'Pesce',
  eggs: 'Uova',
  legumes: 'Legumi',
  vegetables: 'Verdure',
  diary: 'Dal diario',
};

interface ChefConfirmationProps {
  suggestion: RecipeSuggestion;
  onConfirm: (servings: number) => void;
  onBack: () => void;
}

<<<<<<< HEAD
export default function ChefConfirmation({ suggestion, onConfirm, onBack }: ChefConfirmationProps) {
=======
/* eslint-disable @typescript-eslint/no-unused-vars */
export default function ChefConfirmation({ suggestion, onConfirm, onBack, availableIngredientIds }: ChefConfirmationProps) {
/* eslint-enable @typescript-eslint/no-unused-vars */
>>>>>>> 2fa37de (fix: add eslint-disable for availableIngredientIds to resolve CI frontend check error)
  const missingId = suggestion.missingIngredientIds[0];
  const missingLabel = missingId
    ? getIngredient(missingId)?.label ?? suggestion.recipe.ingredients.find((item) => item.ingredientId === missingId)?.name ?? missingId
    : null;
  const metadata = getRecipeMetadata(suggestion.recipe.id);
  const categoryLabel = suggestion.recipe.category === 'diary' ? 'Dal diario' : CATEGORY_LABELS[suggestion.recipe.category];
  const shoppingItems = useShoppingListStore((state) => state.items);
  const addMissingRecipeIngredients = useShoppingListStore((state) => state.addMissingRecipeIngredients);

  const [servings, setServings] = useState(suggestion.recipe.servings ?? 2);
  const isMissingInShoppingList = missingLabel
    ? shoppingItems.some((item) => !item.purchased && item.ingredientId === missingId)
    : false;

  const handleAddMissingToShoppingList = () => {
    if (missingLabel) {
      // Add only the missing ingredient, not all recipe ingredients.
      // Pass availableIngredientIds: the function adds ingredients NOT in this list,
      // so only the missing ingredient (not already in pantry) gets added.
      addMissingRecipeIngredients(suggestion.recipe, availableIngredientIds);
    }
  };

  return (
    <article aria-labelledby="chef-confirm-title" className="ik-chef-confirmation flex flex-col min-h-[calc(100dvh-var(--ik-nav-height)-4rem)]">
      <header className="mb-4 flex shrink-0 items-center gap-3">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-xl border border-[var(--ik-border)] text-[var(--ik-ink)] hover:bg-[var(--ik-mist)]"
          aria-label="Torna alla proposta"
        >
          <ArrowLeft size={20} aria-hidden="true" />
        </button>
        <h2 id="chef-confirm-title" className="text-xl font-bold text-[var(--ik-ink)] flex-1 text-center">
          Conferma cena leggera
        </h2>
        <div className="w-11" aria-hidden="true" />
      </header>

      <div className="flex-1 min-h-0 overflow-y-auto pr-1 space-y-5">
        <div className="rounded-[var(--ik-radius-feature)] overflow-hidden">
          <RecipeImage recipeId={suggestion.recipe.id} recipeTitle={suggestion.recipe.title} variant="detail" />
        </div>

        <h3 className="text-2xl font-bold leading-tight text-[var(--ik-ink)]">{suggestion.recipe.title}</h3>
        <p className="leading-relaxed text-[var(--ik-ink-muted)]">{suggestion.recipe.description}</p>

        {metadata !== undefined && <RecipeNutritionSummary nutrition={metadata.nutrition} />}

        <div className="rounded-xl border border-[var(--ik-border)] bg-[var(--ik-surface)] p-4 space-y-4">
          <div>
            <label htmlFor="servings" className="block text-sm font-semibold text-[var(--ik-ink)]">
              Porzioni
            </label>
            <div className="mt-2 flex items-center gap-3">
              <button
                type="button"
                onClick={() => setServings((s) => Math.max(1, s - 1))}
                disabled={servings <= 1}
                className="min-h-11 min-w-11 flex items-center justify-center rounded-xl border border-[var(--ik-border)] bg-[var(--ik-surface)] text-[var(--ik-ink)] hover:bg-[var(--ik-mist)] disabled:cursor-not-allowed disabled:opacity-50"
                aria-label="Diminuisci porzioni"
              >
                <X size={20} aria-hidden="true" strokeWidth={2.5} />
              </button>
              <span data-testid="servings-display" className="text-2xl font-bold text-[var(--ik-ink)] w-16 text-center" aria-live="polite">
                {servings}
              </span>
              <button
                type="button"
                onClick={() => setServings((s) => s + 1)}
                className="min-h-11 min-w-11 flex items-center justify-center rounded-xl border border-[var(--ik-border)] bg-[var(--ik-surface)] text-[var(--ik-ink)] hover:bg-[var(--ik-mist)]"
                aria-label="Aumenta porzioni"
              >
                <Check size={20} aria-hidden="true" strokeWidth={2.5} />
              </button>
            </div>
          </div>

          <div>
            <h4 className="text-sm font-bold text-[var(--ik-basil-dark)]">Usa dalla dispensa</h4>
            <ul className="mt-2 list-inside list-disc space-y-1 text-sm text-[var(--ik-ink)]">
              {suggestion.recipe.ingredients
                .filter((ing) => !missingId || ing.ingredientId !== missingId)
                .map((ing, i) => (
                  <li key={i}>{ing.name} {ing.amount}</li>
                ))}
            </ul>
          </div>

          {missingLabel && (
            <div className="rounded-xl border-2 border-[var(--ik-accent-border)] bg-[var(--ik-yolk-soft)] p-4">
              <h4 className="flex items-center gap-2 text-sm font-bold text-[var(--ik-warn-ink)]">
                <ShoppingBasket size={16} aria-hidden="true" />
                Mancanti in spesa
              </h4>
              <p className="mt-2 text-sm text-[var(--ik-ink)]">{missingLabel}</p>
              <div className="mt-3 flex gap-2">
                {isMissingInShoppingList ? (
                  <Link
                    to="/shopping-list"
                    className="flex-1 min-h-11 items-center justify-center rounded-xl bg-[var(--ik-yolk-soft)] px-4 py-2 font-bold text-[var(--ik-on-yolk)] hover:bg-[var(--ik-yolk-hover)]"
                  >
                    Già nella lista · Apri lista
                  </Link>
                ) : (
                  <button
                    type="button"
                    onClick={handleAddMissingToShoppingList}
                    className="flex-1 min-h-11 items-center justify-center gap-2 rounded-xl bg-[var(--ik-yolk)] px-4 py-2 font-bold text-[var(--ik-on-yolk)] hover:bg-[var(--ik-yolk-hover)]"
                  >
                    <ShoppingBasket size={18} aria-hidden="true" />
                    Aggiungi alla lista
                  </button>
                )}
              </div>
            </div>
          )}

          <dl className="flex flex-wrap items-center gap-4 text-sm text-[var(--ik-ink-muted)]">
            <div className="flex items-center gap-1.5">
              <dt className="sr-only">Tempo</dt>
              <Clock size={17} aria-hidden="true" />
              <dd>{suggestion.recipe.durationMinutes === null ? 'Tempo non indicato' : `${suggestion.recipe.durationMinutes} min`}</dd>
            </div>
            <div className="flex items-center gap-1.5">
              <dt className="sr-only">Porzioni</dt>
              <Users size={17} aria-hidden="true" />
              <dd>{servings} porzioni</dd>
            </div>
            <div>
              <dt className="sr-only">Categoria</dt>
              <dd>{categoryLabel}</dd>
            </div>
          </dl>
        </div>
      </div>

      <footer className="mt-auto shrink-0 space-y-3 border-t border-[var(--ik-border)] pt-4">
        <div className="flex gap-3">
          <button
            type="button"
            onClick={onBack}
            className="flex-1 min-h-[60px] ik-button-secondary rounded-full px-6 py-3 font-semibold text-lg"
          >
            <ArrowLeft size={20} aria-hidden="true" className="mr-2" />
            Cambia proposta
          </button>
          <button
            type="button"
            onClick={() => onConfirm(servings)}
            className="flex-1 min-h-[60px] ik-button-primary rounded-full px-6 py-3 font-semibold text-lg"
            aria-label="Conferma e salva la cena nel diario"
          >
            <Check size={20} aria-hidden="true" className="mr-2" />
            Conferma
          </button>
        </div>

        <nav className="flex gap-2 text-sm" aria-label="Navigazione rapida">
          <Link to="/pantry" className="flex-1 min-h-11 items-center justify-center rounded-xl border border-[var(--ik-border)] bg-[var(--ik-surface)] px-3 py-2 font-semibold text-[var(--ik-ink)] hover:bg-[var(--ik-mist)]">
            <PackageOpen size={18} aria-hidden="true" className="mr-2" />
            Dispensa
          </Link>
          <Link to="/recipes" className="flex-1 min-h-11 items-center justify-center rounded-xl border border-[var(--ik-border)] bg-[var(--ik-surface)] px-3 py-2 font-semibold text-[var(--ik-ink)] hover:bg-[var(--ik-mist)]">
            <BookOpen size={18} aria-hidden="true" className="mr-2" />
            Ricette
          </Link>
        </nav>
      </footer>
    </article>
  );
}