import { Plus, RefreshCw } from 'lucide-react';
import type { IngredientDefinition } from '../../domain/types';

interface IngredientSuggestionsProps {
  ingredients: IngredientDefinition[];
  onAdd: (ingredient: IngredientDefinition) => void;
  onDismiss: (id: string) => void;
  onRefresh: () => void;
  showEmptyState?: boolean;
}

export default function IngredientSuggestions({ ingredients, onAdd, onDismiss, onRefresh, showEmptyState = false }: IngredientSuggestionsProps) {
  if (ingredients.length === 0 && !showEmptyState) return null;

  return (
    <section aria-labelledby="ingredient-suggestions-title" className="rounded-[var(--ik-radius-panel)] border border-[var(--ik-basil)] bg-[var(--ik-sage)] p-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h3 id="ingredient-suggestions-title" className="font-bold text-[var(--ik-basil-dark)]">Potresti aggiungere</h3>
          <p className="text-sm text-[var(--ik-ink-muted)]">Questi ingredienti non sono ancora nella tua dispensa e possono aprire nuove ricette.</p>
        </div>
        <button
          type="button"
          onClick={onRefresh}
          className="inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-full border border-[var(--ik-basil)] bg-[var(--ik-surface)] px-3 py-2 text-sm font-semibold text-[var(--ik-basil-dark)] hover:border-[var(--ik-basil)] hover:bg-[var(--ik-mist)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--ik-focus)]"
        >
          <RefreshCw size={16} aria-hidden="true" />
          Cambia tutti i suggerimenti
        </button>
      </div>
      {ingredients.length > 0 ? (
        <ul className="mt-3 flex flex-wrap gap-2" aria-label="Ingredienti da valutare">
          {ingredients.map((ingredient) => (
            <li key={ingredient.id} className="flex max-w-full items-center overflow-hidden rounded-full border border-[var(--ik-basil)] bg-[var(--ik-surface)] text-[var(--ik-basil-dark)]">
              <button
                type="button"
                aria-label={`Aggiungi ${ingredient.label}`}
                onClick={() => onAdd(ingredient)}
                className="inline-flex min-h-11 min-w-0 items-center gap-2 px-3 py-2 text-left font-semibold transition hover:bg-[var(--ik-mist)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--ik-focus)]"
              >
                <Plus size={16} aria-hidden="true" />
                <span>{ingredient.label}</span>
              </button>
              <button
                type="button"
                aria-label={`Sostituisci ${ingredient.label}`}
                title="Sostituisci questo suggerimento"
                onClick={() => onDismiss(ingredient.id)}
                className="inline-flex min-h-11 shrink-0 items-center border-l border-[var(--ik-basil)] px-2 text-[var(--ik-basil-dark)] transition hover:bg-[var(--ik-mist)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--ik-focus)]"
              >
                <RefreshCw size={16} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p role="status" className="mt-3 rounded-xl border border-dashed border-[var(--ik-basil)] bg-[var(--ik-surface)]/70 px-3 py-2 text-sm font-medium text-[var(--ik-basil-dark)]">
          Non ci sono altri suggerimenti da mostrare.
        </p>
      )}
    </section>
  );
}