import { ChevronDown } from 'lucide-react';
import RecipeImage from '../suggestions/RecipeImage';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { getIngredient } from '@ikuck/shared/ingredients';
import { RECIPES } from '../../domain/recipes';
import { isDailyResultCurrent, type DailyRecipeSelection } from '../../domain/dailyRecipe';
import { getDailyRecipe, localDateKey } from '../../storage/dailyRecipeStorage';
import { hydratePantryStore, usePantryStore } from '../../store/localPantryStore';
import { hydrateDietProfileStore, useDietProfileStore } from '../../store/dietProfileStore';
import { getActiveDataScope, subscribeActiveDataScope } from '../../sync/scopeContext';

export function DailyRecipeCard() {
  const scope = useSyncExternalStore((listener) => subscribeActiveDataScope(() => listener()), getActiveDataScope, getActiveDataScope);
  const items = usePantryStore((state) => state.pantryItems);
  const staples = usePantryStore((state) => state.stapleIds);
  const pantryReady = usePantryStore((state) => state.hasHydrated);
  const profile = useDietProfileStore((state) => state.profile);
  const dietReady = useDietProfileStore((state) => state.hasHydrated);
  const availableIds = useMemo(() => [...items.map((item) => item.id), ...staples], [items, staples]);
  const [date, setDate] = useState(localDateKey);
  const [state, setState] = useState<{ scope: string; date: string; selection: DailyRecipeSelection | null; error: boolean } | null>(null);

  useEffect(() => { void hydratePantryStore(); void hydrateDietProfileStore(); }, [scope]);
  useEffect(() => {
    const timer = window.setInterval(() => setDate(localDateKey()), 30000);
    const refresh = () => setDate(localDateKey());
    window.addEventListener('focus', refresh);
    return () => { window.clearInterval(timer); window.removeEventListener('focus', refresh); };
  }, []);
  useEffect(() => {
    let current = true;
    setState(null);
    if (pantryReady && dietReady) {
      void getDailyRecipe({ scope, date, recipes: RECIPES, availableIds, profile }).then(
        (selection) => { if (current && getActiveDataScope() === scope) setState({ scope, date, selection, error: false }); },
        () => { if (current && getActiveDataScope() === scope) setState({ scope, date, selection: null, error: true }); },
      );
    }
    return () => { current = false; };
  }, [scope, date, availableIds, profile, pantryReady, dietReady]);

  const visibleState = state !== null && pantryReady && dietReady && isDailyResultCurrent(state, scope, date) ? state : null;
  const selection = visibleState?.selection ?? null;
  const recipe = selection?.recipe ?? null;
  const missingIds = selection?.missingIngredientIds ?? [];
  const missing = new Set(missingIds);
  const meta = recipe === null ? [] : [
    recipe.durationMinutes === null ? 'Tempo non disponibile' : `${recipe.durationMinutes} minuti`,
    ...(recipe.servings === null ? [] : [`${recipe.servings} porzioni`]),
  ];

  return (
    <section
      aria-label="Ricetta del giorno"
      className={`chef-chat-recipe-card mx-4 my-2 rounded-[var(--ik-radius-panel)] border border-[var(--ik-border)] bg-[var(--ik-surface)] ${recipe !== null && visibleState !== null && !visibleState.error ? 'ik-daily-card' : 'p-5'}`}
    >
      {visibleState === null ? (
        <p className="text-sm text-[var(--ik-ink-muted)]" role="status" aria-live="polite">Caricamento ricetta del giorno…</p>
      ) : visibleState.error ? (
        <p className="rounded-xl border border-[var(--ik-tomato-soft)] bg-[var(--ik-tomato-soft)] p-3 text-sm text-[var(--ik-tomato)]" role="alert">
          Non è possibile salvare la proposta su questo dispositivo.
        </p>
      ) : recipe === null ? (
        <p className="text-sm text-[var(--ik-ink-muted)]" role="status">Nessuna ricetta compatibile disponibile nel catalogo.</p>
      ) : (
        <>
          <RecipeImage recipeId={recipe.id} recipeTitle={recipe.title} />
          <details key={`${scope}:${date}:${recipe.id}`}>
            <summary className="block cursor-pointer px-5 pb-5 pt-4 text-[var(--ik-ink)] focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--ik-focus)]">
              <h2 className="text-2xl font-bold leading-tight tracking-[-0.02em]">{recipe.title}</h2>
              <p className="ik-num mt-1 text-sm text-[var(--ik-ink-muted)]">{meta.map((part, index) => <span key={part}>{index > 0 && ' · '}<span>{part}</span></span>)}</p>
              {missingIds.length > 0 ? (
                <p className="mt-3 flex items-baseline gap-2 text-sm text-[var(--ik-ink)]">
                  <span className="ik-mark ik-mark--missing" aria-hidden="true" />
                  <span>Da aggiungere: {missingIds.map((id) => getIngredient(id)?.label ?? id).join(', ')}.</span>
                </p>
              ) : (
                <p className="mt-3 flex items-baseline gap-2 text-sm text-[var(--ik-ink)]">
                  <span className="ik-mark" aria-hidden="true" />
                  <span>Hai tutto in dispensa</span>
                </p>
              )}
              <span className="ik-daily-toggle mt-4 inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold text-[var(--ik-basil-dark)]">
                Ingredienti e procedimento
                <ChevronDown className="h-4 w-4" strokeWidth={2} aria-hidden="true" />
              </span>
            </summary>
            <div className="space-y-5 border-t border-[var(--ik-border)] px-5 pb-6 pt-5 text-[0.9375rem] leading-relaxed text-[var(--ik-ink)]">
              <p className="text-[var(--ik-ink-muted)]">{recipe.description}</p>
              <div>
                <h3 className="mb-2 text-base font-bold">Ingredienti</h3>
                <ul className="space-y-1.5">
                  {recipe.ingredients.map((ingredient) => (
                    <li key={ingredient.ingredientId} className="flex items-baseline gap-2.5">
                      <span className={`ik-mark${missing.has(ingredient.ingredientId) ? ' ik-mark--missing' : ''}`} aria-hidden="true" />
                      <span>
                        <span className="ik-num">{ingredient.amount}</span> {ingredient.name ?? getIngredient(ingredient.ingredientId)?.label ?? ingredient.ingredientId}{ingredient.optional ? <span className="text-[var(--ik-ink-muted)]"> (facoltativo)</span> : ''}
                        {missing.has(ingredient.ingredientId) && <span className="sr-only"> (da comprare)</span>}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
              <div>
                <h3 className="mb-2 text-base font-bold">Procedimento</h3>
                <ol className="list-decimal space-y-2.5 pl-5 marker:text-[var(--ik-ink-muted)]">
                  {recipe.steps.map((step, index) => <li key={index} className="pl-1">{step}</li>)}
                </ol>
              </div>
            </div>
          </details>
        </>
      )}
    </section>
  );
}
