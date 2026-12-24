import RecipeImage from '../suggestions/RecipeImage';
import { Link } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';

type RecipeCardVariant = 'salvata' | 'ai' | 'catalogo';

interface RecipeIngredient {
  name: string;
  amount?: string;
}

interface RecipeCardProps {
  recipeId?: string;
  variant: RecipeCardVariant;
  title: string;
  description?: string;
  ingredients?: ReadonlyArray<RecipeIngredient>;
  showIngredientAmounts?: boolean;
  steps?: ReadonlyArray<string>;
  isExpanded?: boolean;
  onToggle?: () => void;
  detailsId?: string;
  openHref?: string;
  openAriaLabel?: string;
  /** Compact metadata line (time, servings, difficulty) from real recipe data. */
  meta?: string;
  /** Pantry availability badge: symbol + text, never colour alone. */
  availability?: { symbol: string; label: string; tone: 'ready' | 'missing' };
  hideImage?: boolean;
}

const VARIANT_STYLE: Record<
  RecipeCardVariant,
  { label: string; border: string; background: string; text: string }
> = {
  salvata: { label: 'Salvata', border: 'border-transparent', background: 'bg-[var(--ik-sage)]', text: 'text-[var(--ik-basil-dark)]' },
  ai: { label: 'AI', border: 'border-transparent', background: 'bg-[var(--ik-yolk-soft)]', text: 'text-[var(--ik-warn-ink)]' },
  catalogo: { label: 'Catalogo', border: 'border-transparent', background: 'bg-[var(--ik-mist)]', text: 'text-[var(--ik-ink-muted)]' },
};

export default function RecipeCard({
  recipeId,
  variant,
  title,
  description,
  ingredients,
  showIngredientAmounts = false,
  steps,
  isExpanded = false,
  onToggle,
  detailsId,
  openHref,
  openAriaLabel,
  meta,
  availability,
  hideImage = false,
}: RecipeCardProps) {
  const style = VARIANT_STYLE[variant];

  return (
    <article className={`ik-recipe-tile flex min-w-0 flex-col rounded-[var(--ik-radius-panel)] border ${style.border} bg-[var(--ik-surface)] p-2`}>
      {recipeId && !hideImage && <RecipeImage recipeId={recipeId} recipeTitle={title} />}
      <div className="flex min-w-0 flex-1 flex-col px-2 pb-2 pt-1">
        <div className="flex min-w-0 items-start justify-between gap-3">
          <h3 className="min-w-0 text-lg font-semibold leading-snug text-[var(--ik-ink)]">{title}</h3>
          <span className={variant === 'catalogo' ? 'sr-only' : `mt-0.5 shrink-0 whitespace-nowrap rounded-full ${style.background} px-2.5 py-0.5 text-xs font-semibold ${style.text}`}>
            {style.label}
          </span>
        </div>
        {(meta || availability) && (
          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
            {availability && (
              <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold ${availability.tone === 'ready' ? 'bg-[var(--ik-sage)] text-[var(--ik-basil-dark)]' : 'bg-[var(--ik-yolk-soft)] text-[var(--ik-warn-ink)]'}`}>
                <span aria-hidden="true">{availability.symbol}</span>
                {availability.label}
              </span>
            )}
            {meta && <span className="text-xs font-medium text-[var(--ik-ink-muted)]">{meta}</span>}
          </div>
        )}
        {description && description.trim().length > 0 && (
          <p className="mt-1 line-clamp-2 text-sm leading-relaxed text-[var(--ik-ink-muted)]">{description}</p>
        )}
        {isExpanded && detailsId && (
          <div id={detailsId} className="mt-3 space-y-3 border-t border-[var(--ik-border)] pt-3">
            {ingredients && ingredients.length > 0 && (
              <>
                <h4 className="ik-section-label">
                  Ingredienti
                </h4>
                <ul className="space-y-1 text-sm text-[var(--ik-ink)]">
                  {ingredients.map((ingredient, index) => (
                    <li key={`${ingredient.name}-${index}`}>
                      <span>{ingredient.name}</span>
                      {showIngredientAmounts && ingredient.amount && (
                        <span className="ml-1 text-[var(--ik-ink-muted)]">{ingredient.amount}</span>
                      )}
                    </li>
                  ))}
                </ul>
              </>
            )}
            {steps && steps.length > 0 && (
              <>
                <h4 className="ik-section-label">
                  Procedimento
                </h4>
                <ol className="list-decimal space-y-1 pl-5 text-sm text-[var(--ik-ink)]">
                  {steps.map((step, index) => (
                    <li key={index}>{step}</li>
                  ))}
                </ol>
              </>
            )}
          </div>
        )}
        <div className="mt-auto flex flex-wrap items-center gap-2 pt-3">
          {openHref && (
            <Link
              to={openHref}
              aria-label={openAriaLabel ?? `Apri ${title}`}
              className="ik-button-primary min-h-11 px-4 py-2 text-sm"
            >
              Apri ricetta
              <ArrowRight size={16} aria-hidden="true" className="hidden min-[361px]:inline" />
            </Link>
          )}
          {onToggle && (
            <button
              type="button"
              onClick={onToggle}
              aria-expanded={isExpanded}
              aria-controls={detailsId}
              className="min-h-11 rounded-full px-3 text-sm font-semibold text-[var(--ik-ink-muted)] hover:bg-[var(--ik-mist)] hover:text-[var(--ik-ink)]"
            >
              {isExpanded ? 'Nascondi dettagli' : 'Mostra dettagli'}
            </button>
          )}
        </div>
      </div>
    </article>
  );
}
