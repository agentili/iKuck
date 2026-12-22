import { Clock, ShoppingBasket, Sparkles, Check, X, PackageOpen, BookOpen, Users } from 'lucide-react';
import { Link } from 'react-router-dom';
import { getIngredient } from '@ikuck/shared/ingredients';
import { getRecipeMetadata } from '../../domain/recipeMetadata';
import type { RecipeCategory, RecipeSuggestion } from '../../domain/types';
import RecipeNutritionSummary from '../diet/RecipeNutritionSummary';
import RecipeImage from '../suggestions/RecipeImage';

const CATEGORY_LABELS: Record<RecipeCategory, string> = {
  meat: 'Carne',
  fish: 'Pesce',
  eggs: 'Uova',
  legumes: 'Legumi',
  vegetables: 'Verdure',
  diary: 'Dal diario',
};

interface ChefProposalProps {
  suggestion: RecipeSuggestion;
  onScarta: () => void;
  onTieni: () => void;
  isLastProposal: boolean;
}

const StatusBadge = ({
  status,
}: {
  status: 'ready' | 'one-missing' | 'inventa';
}) => {
  const config =
    status === 'ready'
      ? { icon: Check, label: 'Hai tutto', color: 'text-[var(--ik-basil)] bg-[var(--ik-sage)]', symbol: '●' }
      : status === 'one-missing'
        ? { icon: ShoppingBasket, label: 'Ti manca solo…', color: 'text-[var(--ik-warn-ink)] bg-[var(--ik-yolk-soft)]', symbol: '◐' }
        : { icon: Sparkles, label: 'Inventa', color: 'text-[var(--ik-ink-muted)] bg-[var(--ik-mist)]', symbol: '✦' };

  const Icon = config.icon;

  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 font-semibold ${config.color}`}>
      <span aria-hidden="true" className="text-base">{config.symbol}</span>
      <Icon size={14} aria-hidden="true" className="shrink-0" strokeWidth={2.5} />
      <span>{config.label}</span>
    </span>
  );
};

export default function ChefProposal({ suggestion, onScarta, onTieni, isLastProposal }: ChefProposalProps) {
  const missingIngredientId = suggestion.missingIngredientIds[0];
  const missingLabel = missingIngredientId
    ? getIngredient(missingIngredientId)?.label ?? suggestion.recipe.ingredients.find((item) => item.ingredientId === missingIngredientId)?.name ?? missingIngredientId
    : null;
  const metadata = getRecipeMetadata(suggestion.recipe.id);
  const categoryLabel = suggestion.recipe.category === 'diary' ? 'Dal diario' : CATEGORY_LABELS[suggestion.recipe.category];
  const detailHref = suggestion.recipe.diary === undefined
    ? `/recipes/${suggestion.recipe.id}`
    : `/recipes/${encodeURIComponent(suggestion.recipe.diary.savedRecipeId)}?scope=${encodeURIComponent(suggestion.recipe.diary.scope)}`;
  // Status: ready (no missing), one-missing (one missing easy-to-find)
  // 'inventa' state reserved for future AI-generated proposals (not wired in this scope)
  const status = missingLabel ? 'one-missing' : 'ready';

  return (
    <article aria-labelledby="chef-proposal-title" className="ik-chef-proposal flex flex-col min-h-[calc(100dvh-var(--ik-nav-height)-4rem)]">
      <header className="mb-4 flex shrink-0 items-start justify-between gap-3">
        <StatusBadge status={status} />
        <span className="text-xs text-[var(--ik-ink-muted)]" aria-hidden="true">
          {isLastProposal ? 'Ultima proposta' : 'Prossima: Scarta'}
        </span>
      </header>

      <div className="flex-1 min-h-0 overflow-y-auto pr-1">
        <div className="mb-4 rounded-[var(--ik-radius-feature)] overflow-hidden">
          <RecipeImage recipeId={suggestion.recipe.id} recipeTitle={suggestion.recipe.title} variant="detail" />
        </div>

        <h2 id="chef-proposal-title" className="text-2xl font-bold leading-tight text-[var(--ik-ink)]">
          {suggestion.recipe.title}
        </h2>
        <p className="mt-2 leading-relaxed text-[var(--ik-ink-muted)]">{suggestion.recipe.description}</p>

        {metadata !== undefined && <RecipeNutritionSummary nutrition={metadata.nutrition} />}

        {suggestion.quantityWarnings.length > 0 && (
          <p className="mt-3 rounded-xl bg-[var(--ik-yolk-soft)] px-3 py-2 text-sm font-semibold text-[var(--ik-warn-ink)]">
            La quantità potrebbe non bastare per: {suggestion.quantityWarnings.map((id) => getIngredient(id)?.label ?? id).join(', ')}.
          </p>
        )}

        <dl className="mt-5 flex flex-wrap items-center gap-4 text-sm text-[var(--ik-ink-muted)]">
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

        <div className="mt-6 space-y-3">
          <div className="rounded-xl border border-[var(--ik-border)] bg-[var(--ik-surface)] p-4">
            <h3 className="text-xs font-bold text-[var(--ik-basil-dark)]">Ingredienti</h3>
            <ul className="mt-2 list-inside list-disc space-y-1 text-sm text-[var(--ik-ink)]">
              {suggestion.recipe.ingredients.map((ing, i) => (
                <li key={i}>
                  {ing.name} {ing.amount}
                  {ing.ingredientId === missingIngredientId && (
                    <span className="ml-1 text-[var(--ik-warn-ink)]" aria-label="Ti manca"> ◐</span>
                  )}
                </li>
              ))}
            </ul>
            {missingLabel && (
              <p className="mt-3 flex items-center gap-2 text-sm font-semibold text-[var(--ik-warn-ink)]">
                <ShoppingBasket size={16} aria-hidden="true" />
                Ti manca: {missingLabel}
              </p>
            )}
          </div>

          <div className="rounded-xl border border-[var(--ik-border)] bg-[var(--ik-surface)] p-4">
            <h3 className="text-xs font-bold text-[var(--ik-basil-dark)]">Procedimento</h3>
            <ol className="mt-2 list-inside list-decimal space-y-1 text-sm text-[var(--ik-ink)]">
              {suggestion.recipe.steps.map((step, i) => (
                <li key={i}>{step}</li>
              ))}
            </ol>
          </div>
        </div>
      </div>

      <footer className="mt-auto shrink-0 space-y-3 border-t border-[var(--ik-border)] pt-4">
        <div className="flex gap-3">
          <button
            type="button"
            onClick={onScarta}
            className="flex-1 min-h-[60px] ik-button-secondary rounded-full px-6 py-3 font-semibold text-lg"
            aria-label={isLastProposal ? 'Nessun\'altra proposta' : 'Scarta questa proposta'}
          >
            <X size={20} aria-hidden="true" className="mr-2" />
            {isLastProposal ? 'Nessun\'altra proposta' : 'Scarta'}
          </button>
          <button
            type="button"
            onClick={onTieni}
            className="flex-1 min-h-[60px] ik-button-primary rounded-full px-6 py-3 font-semibold text-lg"
            aria-label="Tieni questa proposta e vai alla conferma"
          >
            <Check size={20} aria-hidden="true" className="mr-2" />
            Tieni
          </button>
        </div>

        <nav className="flex gap-2 text-sm" aria-label="Navigazione rapida">
          <Link
            to={detailHref}
            className="flex-1 min-h-11 items-center justify-center rounded-xl border border-[var(--ik-border)] bg-[var(--ik-surface)] px-3 py-2 font-semibold text-[var(--ik-ink)] hover:bg-[var(--ik-mist)]"
          >
            <PackageOpen size={18} aria-hidden="true" className="mr-2" />
            Apri ricetta
          </Link>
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