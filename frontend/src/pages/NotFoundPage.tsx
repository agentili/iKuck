import { ArrowLeft, CookingPot } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';

interface NotFoundPageProps {
  resource?: 'page' | 'recipe';
}

export default function NotFoundPage({ resource = 'recipe' }: NotFoundPageProps) {
  const mainRef = useRef<HTMLElement>(null);
  const isRecipe = resource === 'recipe';

  useEffect(() => {
    mainRef.current?.focus();
  }, []);

  return (
    <main ref={mainRef} id="main-content" tabIndex={-1} className="ik-page mx-auto grid min-h-screen w-full max-w-3xl !max-w-3xl place-content-center px-4 py-12 text-[var(--ik-ink)] sm:px-6">
      <section aria-labelledby="not-found-title" className="ik-surface ik-profile-surface ik-not-found w-full p-8 text-center sm:p-12">
        <CookingPot className="mx-auto h-8 w-8 text-[var(--ik-ink-muted)]" strokeWidth={1.5} aria-hidden="true" />
        <h1 id="not-found-title" className="ik-display-lg mt-5 text-[var(--ik-ink)]">{isRecipe ? 'Ricetta non trovata' : 'Pagina non trovata'}</h1>
        <p className="mx-auto mt-3 max-w-md text-base text-[var(--ik-ink-muted)]">
          {isRecipe ? 'Non è nel catalogo.' : 'Questo indirizzo non esiste.'}
        </p>
        <Link to={isRecipe ? '/recipes' : '/'} className="ik-button-primary mx-auto mt-7 inline-flex min-h-12 max-w-full items-center justify-center gap-2 px-6 py-3 text-center focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ik-focus)]">
          <ArrowLeft size={18} aria-hidden="true" />
          {isRecipe ? 'Torna alle ricette' : 'Torna alla home'}
        </Link>
      </section>
    </main>
  );
}
