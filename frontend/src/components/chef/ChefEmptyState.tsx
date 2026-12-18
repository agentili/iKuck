import { PackageOpen, BookOpen, Sparkles, ArrowRight } from 'lucide-react';
import { Link } from 'react-router-dom';

interface ChefEmptyStateProps {
  onNewSearch: () => void;
}

export default function ChefEmptyState({ onNewSearch }: ChefEmptyStateProps) {
  return (
    <article aria-labelledby="chef-empty-title" className="ik-chef-empty flex flex-col min-h-[calc(100dvh-var(--ik-nav-height)-4rem)] items-center justify-center px-4">
      <header className="mb-6 text-center">
        <div className="mx-auto mb-4 inline-flex h-16 w-16 items-center justify-center rounded-2xl bg-[var(--ik-mist)] text-[var(--ik-ink-muted)]">
          <Sparkles size={32} aria-hidden="true" />
        </div>
        <h2 id="chef-empty-title" className="text-2xl font-bold text-[var(--ik-ink)]">
          Fine delle proposte
        </h2>
        <p className="mt-2 max-w-xs text-[var(--ik-ink-muted)]">
          Non ci sono altre ricette che corrispondono ai tuoi ingredienti attuali.
        </p>
      </header>

      <div className="w-full max-w-md space-y-3">
        <button
          type="button"
          onClick={onNewSearch}
          className="w-full min-h-[60px] ik-button-primary rounded-full px-6 py-3 font-semibold text-lg"
        >
          <Sparkles size={20} aria-hidden="true" className="mr-2" />
          Nuova ricerca
        </button>

        <nav className="grid gap-3 sm:grid-cols-2" aria-label="Alternative">
          <Link
            to="/pantry"
            className="min-h-[60px] flex items-center justify-center gap-2 rounded-xl border-2 border-[var(--ik-border)] bg-[var(--ik-surface)] px-4 py-3 font-semibold text-[var(--ik-ink)] hover:border-[var(--ik-basil)] hover:bg-[var(--ik-sage)]"
          >
            <PackageOpen size={22} aria-hidden="true" />
            <span>Aggiungi ingredienti</span>
            <ArrowRight size={18} aria-hidden="true" />
          </Link>
          <Link
            to="/recipes"
            className="min-h-[60px] flex items-center justify-center gap-2 rounded-xl border-2 border-[var(--ik-border)] bg-[var(--ik-surface)] px-4 py-3 font-semibold text-[var(--ik-ink)] hover:border-[var(--ik-basil)] hover:bg-[var(--ik-sage)]"
          >
            <BookOpen size={22} aria-hidden="true" />
            <span>Sfoglia ricette</span>
            <ArrowRight size={18} aria-hidden="true" />
          </Link>
        </nav>
      </div>

      <p className="mt-6 text-xs text-[var(--ik-ink-muted)] text-center">
        Oppure genera una ricetta con l'AI dalla sezione «Ricette AI private» qui sotto.
      </p>
    </article>
  );
}