import { ChefHat, Plus, X, ArrowRight } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { getIngredient, inferIngredientCategory, parseIngredientInput, registerIngredient, type IngredientCategory } from '@ikuck/shared/ingredients';
import type { IngredientDefinition, ParsedIngredient } from '../domain/types';
import {
  hydratePantryStore,
  recoverPantryStoreArchivedConflict,
  recoverPantryStoreConflict,
  usePantryStore,
} from '../store/localPantryStore';
import {
  readPantryConflictArchive,
  type PantrySnapshotConflictArchiveEntry,
  type PantrySnapshotConflictCopy,
} from '../storage/pantryStorage';
import { getActiveDataScope, subscribeActiveDataScope, type SyncScope } from '../sync/scopeContext';
import { loadCustomIngredients } from '../storage/customIngredientsStorage';
import { useDietProfileStore } from '../store/dietProfileStore';
import {
  persistenceDomains,
  retryPersistence,
  usePersistenceStatusStore,
  isPantrySnapshotConflictError,
  isPantrySnapshotConflictBackupError,
  type PersistenceDomain,
  type PersistenceState,
} from '../store/persistenceStatusStore';
import { findHelpfulIngredients, createSeededRandom } from '../domain/suggestions';
import { useHouseStore } from '../house/houseStore';
import CandidatesInbox from '../components/pantry/CandidatesInbox';
import PageSection from '../components/ui/PageSection';
import PantryDarkModeProvider from '../components/pantry/PantryDarkModeProvider';
import DietFiltersPanel from '../components/diet/DietFiltersPanel';

const persistenceLabels: Record<PersistenceDomain, string> = {
  pantry: 'dispensa',
  'shopping-list': 'lista della spesa',
  activity: 'attività',
  diet: 'preferenze alimentari',
};

const blockingPersistenceStates: readonly PersistenceState[] = ['memory-only', 'sync-error'];

const PANTRY_CATEGORY_ORDER: readonly IngredientCategory[] = [
  'vegetable',
  'fruit',
  'nuts',
  'meat',
  'fish',
  'grain',
  'egg',
  'legume',
  'dairy',
  'spice',
  'sweet',
  'drink',
  'baking',
  'staple',
  'other',
];

const CATEGORY_LABELS: Record<IngredientCategory, string> = {
  staple: 'Ingredienti di base',
  grain: 'Pasta e cereali',
  meat: 'Carne',
  fish: 'Pesce',
  egg: 'Uova',
  legume: 'Legumi',
  vegetable: 'Verdura',
  fruit: 'Frutta',
  nuts: 'Frutta secca',
  dairy: 'Latticini e formaggi',
  spice: 'Spezie',
  sweet: 'Dolci e dolcificanti',
  drink: 'Bevande',
  baking: 'Lievitanti',
  other: 'Altri ingredienti',
};

type PantryCategoryGroup = {
  key: IngredientCategory | 'other';
  label: string;
  items: ParsedIngredient[];
};

const isPantryConflictForScope = (error: unknown, scope: SyncScope): boolean => (
  isPantrySnapshotConflictError(error)
    && typeof error === 'object'
    && error !== null
    && 'scope' in error
    && error.scope === scope
);

const pantryCopySummary = (copy: PantrySnapshotConflictCopy): string => {
  const itemLabels = copy.snapshot.pantryItems.map((item) => item.label);
  const lotCount = copy.snapshot.pantryLots?.length ?? 0;
  const stapleCount = copy.snapshot.stapleIds.length;
  const stapleSummary = `${stapleCount} ${stapleCount === 1 ? 'ingrediente di base' : 'ingredienti di base'}`;
  return `${itemLabels.length} ${itemLabels.length === 1 ? 'ingrediente' : 'ingredienti'}${itemLabels.length > 0 ? `: ${itemLabels.join(', ')}` : ''}; ${lotCount} ${lotCount === 1 ? 'lotto' : 'lotti'}; ${stapleSummary}`;
};

function InventoryDisclosure({ children, count }: { children: ReactNode; count: number }) {
  return (
    <details className="ik-disclosure mb-6 max-w-3xl min-w-0 rounded-[var(--ik-radius-panel)] border border-[var(--ik-border)] bg-[var(--ik-surface)] p-4 sm:p-5" open>
      <summary className="flex min-h-11 flex-wrap gap-2 font-bold">
        <span>Inventario</span>
        <span className="text-sm font-semibold text-[var(--ik-ink-muted)]">
          {count === 0 ? 'Dispensa vuota' : `${count} ${count === 1 ? 'ingrediente' : 'ingredienti'}`}
        </span>
      </summary>
      <div className="min-w-0 border-t border-[var(--ik-border)] pt-4">{children}</div>
    </details>
  );
}

function CategoryChip({ label, onRemove, known = true }: { label: string; onRemove: () => void; known?: boolean }) {
  return (
    <li className="flex min-w-0 items-center gap-2">
      <span className="font-semibold text-[var(--ik-ink)]">{label}</span>
      {!known && <small className="max-w-32 text-xs leading-tight text-[var(--ik-yolk)]">Ingrediente personalizzato</small>}
      <button
        type="button"
        aria-label={`Rimuovi ${label}`}
        title={`Rimuovi ${label}`}
        data-testid={`remove-${label.toLowerCase().replace(/\s+/g, '-')}`}
        onClick={onRemove}
        className="ml-auto grid min-h-11 min-w-11 place-items-center rounded-full text-[var(--ik-tomato)] hover:bg-[var(--ik-tomato-soft)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--ik-focus)]"
      >
        <X size={16} aria-hidden="true" />
        <span style={{ position: 'absolute', left: '-10000px', top: 'auto', width: '1px', height: '1px', overflow: 'hidden' }}>Rimuovi {label}</span>
      </button>
    </li>
  );
}

function QuickAddFeedback({ message, onDismiss }: { message: string; onDismiss: () => void }) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-20 left-4 right-4 z-50 md:bottom-24 md:left-auto md:right-4 md:w-80 animate-slide-up"
      style={{ animation: 'slideUp 0.3s ease-out' }}
    >
      <div className="flex items-center gap-3 rounded-[var(--ik-radius-panel)] border border-[var(--ik-basil)] bg-[var(--ik-sage)] px-4 py-3 shadow-lg">
        <div className="flex-1 min-w-0">
          <p className="text-sm font-semibold text-[var(--ik-basil-dark)]">{message}</p>
        </div>
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Chiudi notifica"
          className="shrink-0 grid min-h-8 min-w-8 place-items-center rounded-full text-[var(--ik-basil-dark)] hover:bg-[var(--ik-ink-muted)] hover:text-[var(--ik-porcelain)]"
        >
          <X size={16} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

export default function PantryPage() {
  const activeScope = useSyncExternalStore(
    (listener) => subscribeActiveDataScope(() => listener()),
    getActiveDataScope,
    getActiveDataScope,
  );
  const hasHydrated = usePantryStore((state) => state.hasHydrated);
  const pantryItems = usePantryStore((state) => state.pantryItems);
  const pantryLots = usePantryStore((state) => state.pantryLots);
  const stapleIds = usePantryStore((state) => state.stapleIds);
  const addIngredients = usePantryStore((state) => state.addIngredients);
  const addPantryLot = usePantryStore((state) => state.addPantryLot);
  const updatePantryLot = usePantryStore((state) => state.updatePantryLot);
  const removePantryLot = usePantryStore((state) => state.removePantryLot);
  const restorePantryLot = usePantryStore((state) => state.restorePantryLot);
  const removeIngredient = usePantryStore((state) => state.removeIngredient);
  const toggleStaple = usePantryStore((state) => state.toggleStaple);
  const dietProfile = useDietProfileStore((state) => state.profile);
  const setDietProfile = useDietProfileStore((state) => state.setDietProfile);
  const resetDietProfile = useDietProfileStore((state) => state.resetDietProfile);
  const house = useHouseStore((state) => state.state?.house ?? null);
  const persistenceStatuses = usePersistenceStatusStore((state) => state.statuses);
  const [ingredientSuggestionSeed, setIngredientSuggestionSeed] = useState(0);
  const [dismissedIngredientSuggestionIds, setDismissedIngredientSuggestionIds] = useState<string[]>([]);
  const [selectedConflictCopy, setSelectedConflictCopy] = useState<{ scope: SyncScope; copyId: string } | null>(null);
  const selectedConflictCopyId = selectedConflictCopy?.scope === activeScope ? selectedConflictCopy.copyId : '';
  const [recoveryError, setRecoveryError] = useState<{ scope: SyncScope; message: string } | null>(null);
  const visibleRecoveryError = recoveryError?.scope === activeScope ? recoveryError.message : null;
  const [archiveState, setArchiveState] = useState<{
    scope: SyncScope;
    entries: PantrySnapshotConflictArchiveEntry[];
  }>(() => ({ scope: getActiveDataScope(), entries: [] }));
  const archivedConflicts = archiveState.scope === activeScope ? archiveState.entries : [];
  const [selectedArchivedCopy, setSelectedArchivedCopy] = useState<{
    scope: SyncScope;
    archiveId: string;
    copyId: string;
  } | null>(null);
  const [archiveRecoveryError, setArchiveRecoveryError] = useState<{ scope: SyncScope; message: string } | null>(null);
  const visibleArchiveRecoveryError = archiveRecoveryError?.scope === activeScope ? archiveRecoveryError.message : null;

  // Search state
  const [searchQuery, setSearchQuery] = useState('');
  const [searchSuggestionsOpen, setSearchSuggestionsOpen] = useState(false);
  const [activeSearchSuggestionIndex, setActiveSearchSuggestionIndex] = useState(-1);
  const [quickAddFeedback, setQuickAddFeedback] = useState<{ message: string; timeoutId: ReturnType<typeof setTimeout> } | null>(null);

  useEffect(() => {
    void hydratePantryStore();
  }, []);

  useEffect(() => {
    let active = true;
    const scope = activeScope;
    setArchiveState({ scope, entries: [] });
    void readPantryConflictArchive(scope).then((entries) => {
      if (active && getActiveDataScope() === scope) setArchiveState({ scope, entries });
    });
    return () => { active = false; };
  }, [activeScope]);

  useEffect(() => {
    if (!hasHydrated) return;
    const saved = loadCustomIngredients();
    for (const def of saved) {
      registerIngredient(def);
    }
    usePantryStore.getState().reconcileKnownFlags();
  }, [hasHydrated]);

  const persistenceIssue = persistenceDomains
    .map((domain) => ({ domain, status: persistenceStatuses[domain] }))
    .filter(({ domain, status }) => !(domain === 'pantry'
      && isPantrySnapshotConflictError(status.error)
      && !isPantryConflictForScope(status.error, activeScope)))
    .find(({ status }) => blockingPersistenceStates.includes(status.state));
  const pantryConflict = persistenceIssue?.domain === 'pantry'
    && isPantryConflictForScope(persistenceIssue.status.error, activeScope);
  const conflictCopies = pantryConflict && typeof persistenceIssue.status.error === 'object'
    && persistenceIssue.status.error !== null && 'copies' in persistenceIssue.status.error
    && Array.isArray(persistenceIssue.status.error.copies)
    ? persistenceIssue.status.error.copies as PantrySnapshotConflictCopy[]
    : [];
  const malformedPantryConflict = pantryConflict
    && isPantrySnapshotConflictBackupError(persistenceIssue?.status.error);
  const conflictCopyCount = conflictCopies.length;

  const availableIngredientIds = useMemo(
    () => [...pantryItems.map((item) => item.id), ...stapleIds],
    [pantryItems, stapleIds],
  );

  const groupedPantryItems = useMemo<PantryCategoryGroup[]>(() => {
    const byCategory = new Map<IngredientCategory | 'other', ParsedIngredient[]>();
    for (const item of pantryItems) {
      const category = getIngredient(item.id)?.category ?? inferIngredientCategory(item.label) ?? 'other';
      const bucket = byCategory.get(category);
      if (bucket === undefined) {
        byCategory.set(category, [item]);
      } else {
        bucket.push(item);
      }
    }

    const groups: PantryCategoryGroup[] = [];
    for (const category of PANTRY_CATEGORY_ORDER) {
      const items = byCategory.get(category);
      if (items !== undefined) {
        groups.push({
          key: category,
          label: CATEGORY_LABELS[category],
          items: [...items].sort((a, b) => a.label.localeCompare(b.label, 'it')),
        });
      }
    }
    return groups;
  }, [pantryItems]);

  const suggestedIngredients = useMemo(
    () => findHelpfulIngredients(availableIngredientIds, 5, {
      excludedIds: dismissedIngredientSuggestionIds,
      random: ingredientSuggestionSeed === 0 ? undefined : createSeededRandom(ingredientSuggestionSeed),
    }),
    [availableIngredientIds, dismissedIngredientSuggestionIds, ingredientSuggestionSeed],
  );

  // Search suggestions
  const searchSuggestions = useMemo(() => {
    const normalizedQuery = searchQuery.trim().toLowerCase();
    if (normalizedQuery.length < 2) return [];

    return getAllIngredients()
      .filter((ingredient) =>
        !ingredient.staple &&
        [ingredient.label, ...ingredient.aliases].some((candidate) =>
          candidate.toLowerCase().includes(normalizedQuery)
        )
      )
      .slice(0, 8);
  }, [searchQuery]);

  if (!hasHydrated) {
    return (
      <PantryDarkModeProvider>
        <main className="mx-auto flex min-h-screen w-full max-w-6xl items-center justify-center px-4 py-8 sm:px-6 lg:px-8">
          <p role="status" className="rounded-[var(--ik-radius-panel)] border border-[var(--ik-border)] bg-[var(--ik-surface)] px-5 py-4 font-semibold text-[var(--ik-ink)]">
            Caricamento della tua dispensa…
          </p>
        </main>
      </PantryDarkModeProvider>
    );
  }

  const handleSuggestedIngredient = (ingredient: IngredientDefinition) => {
    addIngredients([{ id: ingredient.id, label: ingredient.label, known: true }]);
    showQuickAddFeedback(`Aggiunto: ${ingredient.label}`);
  };

  const refreshIngredientSuggestions = () => {
    setIngredientSuggestionSeed((seed) => seed + 1);
    setDismissedIngredientSuggestionIds([]);
  };

  const dismissIngredientSuggestion = (id: string) => {
    setDismissedIngredientSuggestionIds((current) => current.includes(id) ? current : [...current, id]);
  };

  const handlePantryConflictRecovery = async () => {
    const scope = activeScope;
    if (!selectedConflictCopyId || selectedConflictCopy?.scope !== scope || getActiveDataScope() !== scope) return;
    setRecoveryError(null);
    try {
      await recoverPantryStoreConflict(selectedConflictCopyId);
      if (getActiveDataScope() !== scope) return;
      setSelectedConflictCopy(null);
      const entries = await readPantryConflictArchive(scope);
      if (getActiveDataScope() === scope) setArchiveState({ scope, entries });
    } catch (error) {
      if (getActiveDataScope() !== scope) return;
      if (isPantrySnapshotConflictError(error)) setSelectedConflictCopy(null);
      setRecoveryError({
        scope,
        message: 'Il recupero non è riuscito. Il backup resta conservato e le scritture restano sospese.',
      });
    }
  };

  const handleArchivedPantryRecovery = async (archiveId: string) => {
    if (selectedArchivedCopy === null || selectedArchivedCopy.scope !== activeScope
      || selectedArchivedCopy.archiveId !== archiveId || getActiveDataScope() !== activeScope) return;
    const scope = activeScope;
    setArchiveRecoveryError(null);
    try {
      await recoverPantryStoreArchivedConflict(archiveId, selectedArchivedCopy.copyId);
      if (getActiveDataScope() !== scope) return;
      setSelectedArchivedCopy(null);
      const entries = await readPantryConflictArchive(scope);
      if (getActiveDataScope() === scope) setArchiveState({ scope, entries });
    } catch {
      if (getActiveDataScope() !== scope) return;
      setSelectedArchivedCopy(null);
      setArchiveRecoveryError({
        scope,
        message: 'Il ripristino non è riuscito. La dispensa attuale e il backup archiviato restano conservati.',
      });
    }
  };

  const showQuickAddFeedback = (message: string) => {
    if (quickAddFeedback) {
      clearTimeout(quickAddFeedback.timeoutId);
    }
    const timeoutId = setTimeout(() => {
      setQuickAddFeedback(null);
    }, 3000);
    setQuickAddFeedback({ message, timeoutId });
  };

  const handleSearchSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = searchQuery.trim();
    if (!trimmed) return;
    // Parse multiple ingredients separated by comma, semicolon, or newline
    const items = parseIngredientInput(trimmed);
    if (items.length === 0) return;
    addIngredients(items);
    const labels = items.map((item) => item.label).join(', ');
    const message = items.length === 1
      ? `Aggiunto: ${labels}`
      : `Aggiunti ${items.length} ingredienti: ${labels}`;
    showQuickAddFeedback(message);
    setSearchQuery('');
    setSearchSuggestionsOpen(false);
    setActiveSearchSuggestionIndex(-1);
  };

  const handleSearchKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      if (!searchSuggestionsOpen) return;
      event.preventDefault();
      setSearchSuggestionsOpen(false);
      setActiveSearchSuggestionIndex(-1);
      return;
    }

    if (!searchSuggestionsOpen || searchSuggestions.length === 0) return;

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveSearchSuggestionIndex((current) => (current + 1) % searchSuggestions.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveSearchSuggestionIndex((current) => (current <= 0 ? searchSuggestions.length - 1 : current - 1));
    } else if (event.key === 'Enter' && activeSearchSuggestionIndex >= 0) {
      event.preventDefault();
      const activeSuggestion = searchSuggestions[activeSearchSuggestionIndex];
      if (activeSuggestion !== undefined) {
        addIngredients([{ id: activeSuggestion.id, label: activeSuggestion.label, known: true }]);
        showQuickAddFeedback(`Aggiunto: ${activeSuggestion.label}`);
        setSearchQuery('');
        setSearchSuggestionsOpen(false);
        setActiveSearchSuggestionIndex(-1);
      }
    }
  };

  const handleSearchChange = (value: string) => {
    setSearchQuery(value);
    setSearchSuggestionsOpen(true);
    setActiveSearchSuggestionIndex(-1);
  };

  const handleSearchFocus = () => {
    if (searchSuggestions.length > 0) setSearchSuggestionsOpen(true);
  };

  const showSearchSuggestions = searchSuggestionsOpen && searchSuggestions.length > 0 && searchQuery.trim().length >= 2;
  const activeSearchSuggestion = activeSearchSuggestionIndex >= 0 ? searchSuggestions[activeSearchSuggestionIndex] : undefined;

  const inventory = (
    <>
      <ul aria-label="La tua dispensa" className="space-y-4" role="list">
        {pantryItems.length > 0 && groupedPantryItems.map((group) => (
          <li key={group.key} className="space-y-2">
            <h3 className="text-sm font-bold text-[var(--ik-basil-dark)] uppercase tracking-wide">
              {group.label}
            </h3>
            <ul className="space-y-1" role="list">
              {group.items.map((item) => (
                <CategoryChip
                  key={item.id}
                  label={item.label}
                  known={item.known}
                  onRemove={() => removeIngredient(item.id)}
                />
              ))}
            </ul>
          </li>
        ))}
        <li className="text-sm text-[var(--ik-ink-muted)] empty-state">
          {pantryItems.length > 0 ? pantryItems.length === 1 ? "1 ingrediente" : pantryItems.length + " ingredienti" : "Dispensa vuota"}</li>
      </ul>
      <Link
        to="/cucina"
        className="ik-button-primary flex min-h-12 w-full min-w-0 flex-col items-center justify-center gap-1 px-2 py-1 text-center text-sm font-bold leading-snug sm:inline-flex sm:w-auto sm:flex-row sm:gap-2 sm:px-4 sm:py-3 sm:text-base"
        aria-disabled={pantryItems.length === 0}
      >
        <ChefHat size={19} aria-hidden="true" />
        <span className="block w-full">Trova ricette</span>
        <ArrowRight size={18} aria-hidden="true" />
      </Link>
    </>
  );

  return (
    <PantryDarkModeProvider>
      <main id="main-content" className="ik-page mx-auto min-h-screen w-full max-w-6xl px-4 pb-8 pt-5 sm:px-6 sm:pt-8 lg:px-8">
        <header className="ik-page-intro mb-5 max-w-2xl sm:mb-7">
          <h1>La tua dispensa</h1>
          <p className="mt-3 text-base text-[var(--ik-ink-muted)]">Quello che hai in casa.</p>
        </header>

        {persistenceIssue !== undefined && (
          <div role="alert" className="mb-5 max-w-3xl rounded-[var(--ik-radius-panel)] border-2 border-[var(--ik-tomato)] bg-[var(--ik-tomato-soft)] px-4 py-3 text-[var(--ik-ink)]">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p>
                {malformedPantryConflict
                  ? 'Il backup della dispensa è stato conservato, ma i dati non sono leggibili. Non è disponibile alcuna copia sicura da scegliere; le modifiche e la sincronizzazione restano sospese.'
                  : pantryConflict
                  ? conflictCopyCount === 1
                    ? 'La dispensa ha una copia recuperabile. È conservata; le scritture sono sospese e la sincronizzazione è bloccata finché non scegli una versione.'
                    : conflictCopyCount > 1
                    ? `La dispensa ha ${conflictCopyCount} copie recuperabili. Sono tutte conservate; le scritture sono sospese e la sincronizzazione è bloccata finché non scegli una versione.`
                    : 'La dispensa è in conflitto. Le scritture sono sospese e la sincronizzazione è bloccata finché non scegli una versione.'
                  : persistenceIssue.status.state === 'memory-only'
                  ? `Le modifiche alla ${persistenceLabels[persistenceIssue.domain]} sono disponibili solo in memoria.`
                  : `La sincronizzazione della ${persistenceLabels[persistenceIssue.domain]} non è riuscita.`}
                {!pantryConflict && ' Puoi riprovare quando vuoi.'}
              </p>
              {pantryConflict && conflictCopies.length > 0 ? (
                <div className="w-full space-y-3 border-t pt-3 border-[var(--ik-border-strong)]">
                  <fieldset role="radiogroup" aria-label="Seleziona la copia da ripristinare" className="grid gap-2 sm:grid-cols-2">
                    <legend className="mb-2 font-bold">Scegli quale copia diventerà attiva</legend>
                    {conflictCopies.map((copy) => {
                      return (
                        <label key={copy.id} className="flex min-h-12 cursor-pointer items-start gap-3 rounded-xl border-2 p-3 border-[var(--ik-border-strong)] bg-[var(--ik-surface)]">
                          <input
                            type="radio"
                            name="pantry-conflict-copy"
                            value={copy.id}
                            checked={selectedConflictCopyId === copy.id}
                            onChange={() => setSelectedConflictCopy({ scope: activeScope, copyId: copy.id })}
                            className="mt-1 h-5 w-5 accent-[var(--ik-basil)]"
                          />
                          <span className="min-w-0">
                            <span className="block font-bold">{copy.label}</span>
                            <span className="block text-sm leading-relaxed">{pantryCopySummary(copy)}</span>
                          </span>
                        </label>
                      );
                    })}
                  </fieldset>
                  <p className="text-sm">{conflictCopyCount === 1
                    ? 'La copia resta nel backup fino al completamento del recupero. Non verrà unita o eliminata.'
                    : 'Le copie non selezionate restano nel backup. Non verranno unite o eliminate.'}</p>
                  {visibleRecoveryError !== null && <p role="status" className="font-semibold">{visibleRecoveryError}</p>}
                  <button
                    type="button"
                    onClick={() => void handlePantryConflictRecovery()}
                    disabled={!selectedConflictCopyId}
                    className="min-h-11 rounded-full border px-4 py-2 font-semibold disabled:cursor-not-allowed disabled:opacity-50 border-[var(--ik-tomato)] bg-[var(--ik-surface)] text-[var(--ik-ink)] enabled:hover:bg-[var(--ik-sage)]"
                  >
                    Usa questa copia
                  </button>
                </div>
              ) : !pantryConflict ? (
                <button type="button" onClick={() => void retryPersistence(persistenceIssue.domain)} className="min-h-11 rounded-full border border-[var(--ik-tomato)] bg-[var(--ik-surface)] px-3 py-1.5 font-semibold text-[var(--ik-ink)] hover:bg-[var(--ik-sage)]">Riprova</button>
              ) : null}
            </div>
          </div>
        )}

        {/* Search + Quick Add Section */}
        <PageSection
          title="Aggiungi ingredienti"
          titleId="pantry-items-title"
          className="max-w-3xl bg-[var(--ik-sage)] sm:space-y-5"
        >
          <div className="min-w-0">
            <form onSubmit={handleSearchSubmit} className="relative min-w-0 space-y-3">
              <label htmlFor="pantry-search-input" className="block text-sm font-semibold text-[var(--ik-ink)]">
                Cerca e aggiungi
              </label>
              <div className="relative">
                <div className="ik-ingredient-entry flex gap-3 min-w-0 flex-col sm:flex-row">
                  <input
                    id="pantry-search-input"
                    role="combobox"
                    value={searchQuery}
                    onChange={(event) => handleSearchChange(event.target.value)}
                    onFocus={handleSearchFocus}
                    onKeyDown={handleSearchKeyDown}
                    aria-autocomplete="list"
                    aria-controls="pantry-search-suggestions"
                    aria-expanded={showSearchSuggestions}
                    aria-activedescendant={activeSearchSuggestion === undefined ? undefined : `pantry-search-suggestion-${activeSearchSuggestion.id}`}
                    aria-describedby="pantry-search-help"
                    placeholder="es. pasta, pomodori, tonno"
                    autoComplete="off"
                    className="ik-input min-h-12 min-w-0 flex-1 rounded-2xl border-2 px-4 py-3 text-base outline-none transition border-[var(--ik-border)] bg-[var(--ik-surface)] text-[var(--ik-ink)] focus:border-[var(--ik-basil)] focus:ring-4 focus:ring-[var(--ik-sage)]"
                  />
                  <button
                    type="submit"
                    aria-label="Aggiungi ingredienti"
                    className="ik-button-primary inline-flex shrink-0 items-center justify-center rounded-xl transition min-h-12 gap-2 rounded-2xl px-3 py-3 text-sm font-semibold sm:px-5 sm:text-base w-full min-w-0 whitespace-normal text-center sm:w-auto text-[var(--ik-porcelain)]"
                    disabled={!searchQuery.trim()}
                  >
                    <Plus size={19} aria-hidden="true" />
                    <span className="hidden sm:inline">Aggiungi</span>
                  </button>
                </div>
                <p id="pantry-search-help" className="mt-1 text-sm text-[var(--ik-ink-muted)]">Più ingredienti? Separali con una virgola.</p>
                {showSearchSuggestions && (
                  <ul id="pantry-search-suggestions" role="listbox" aria-label="Ingredienti suggeriti" className="absolute left-0 right-0 z-20 mt-1 grid gap-1 rounded-2xl border border-[var(--ik-border)] bg-[var(--ik-surface)] p-2 shadow-xl sm:right-auto sm:min-w-72">
                    {searchSuggestions.map((ingredient) => (
                      <li
                        key={ingredient.id}
                        id={`pantry-search-suggestion-${ingredient.id}`}
                        role="option"
                        aria-selected={ingredient.id === activeSearchSuggestion?.id}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => {
                          addIngredients([{ id: ingredient.id, label: ingredient.label, known: true }]);
                          showQuickAddFeedback(`Aggiunto: ${ingredient.label}`);
                          setSearchQuery('');
                          setSearchSuggestionsOpen(false);
                          setActiveSearchSuggestionIndex(-1);
                        }}
                        className={`flex min-h-11 cursor-pointer items-center rounded-xl px-3 py-2 text-left font-medium text-[var(--ik-ink)] hover:bg-[var(--ik-mist)] ${ingredient.id === activeSearchSuggestion?.id ? 'bg-[var(--ik-mist)]' : ''}`}
                      >
                        {ingredient.label}
                      </li>
                    ))}
                  </ul>
                )}
                {searchSuggestionsOpen && searchQuery.trim().length >= 2 && searchSuggestions.length === 0 && (
                  <div id="pantry-search-empty" role="status" aria-live="polite" aria-label="Nessun risultato per la ricerca" className="absolute left-0 right-0 z-20 mt-1 rounded-2xl border border-[var(--ik-border)] bg-[var(--ik-surface)] p-3 shadow-xl sm:right-auto sm:min-w-72">
                    <p className="text-sm font-medium text-[var(--ik-ink-muted)] text-center">
                      Nessun ingrediente trovato per «{searchQuery.trim()}»
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        setSearchQuery('');
                        setSearchSuggestionsOpen(false);
                        setActiveSearchSuggestionIndex(-1);
                      }}
                      className="mt-2 block w-full min-h-11 rounded-xl border border-[var(--ik-tomato)] bg-[var(--ik-surface)] px-3 py-2 text-sm font-semibold text-[var(--ik-tomato)] hover:bg-[var(--ik-tomato-soft)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--ik-focus)]"
                    >
                      Pulisci ricerca
                    </button>
                  </div>
                )}
              </div>
            </form>
          </div>
        </PageSection>

        {/* Inventory */}
        <InventoryDisclosure count={pantryItems.length}>{inventory}</InventoryDisclosure>

        {/* House candidates inbox */}
        {house !== null && <CandidatesInbox houseId={house.id} hideWhenEmpty />}

        {/* Archived conflicts */}
        {!pantryConflict && archivedConflicts.length > 0 && (
          <details className="ik-disclosure mt-4 rounded-[var(--ik-radius-panel)] border border-[var(--ik-yolk)] bg-[var(--ik-yolk-soft)] p-4 sm:p-5">
            <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3">
              <span className="font-bold text-[var(--ik-warn-ink)]">Copie archiviate della dispensa</span>
              <span className="rounded-full bg-[var(--ik-surface)] px-3 py-1 text-sm font-semibold text-[var(--ik-warn-ink)]">
                {archivedConflicts.length} {archivedConflicts.length === 1 ? 'recupero' : 'recuperi'}
              </span>
            </summary>
            <div className="mt-4 space-y-4 border-t border-[var(--ik-accent-border)] pt-4">
              <p className="max-w-3xl text-sm leading-relaxed text-[var(--ik-warn-ink)]">
                Puoi consultare tutte le copie conservate e sceglierne una da ripristinare. La dispensa attuale sarà conservata in un nuovo backup prima del ripristino.
              </p>
              {archivedConflicts.map((entry) => (
                <fieldset
                  key={entry.id}
                  role="radiogroup"
                  aria-label={`Seleziona una copia archiviata del recupero ${entry.id}`}
                  className="grid gap-2 rounded-2xl border border-[var(--ik-accent-border)] bg-[var(--ik-surface)] p-3 sm:grid-cols-2"
                >
                  <legend className="px-1 font-bold text-[var(--ik-warn-ink)]">Conflitto archiviato · {new Date(entry.createdAt).toLocaleDateString('it-IT')}</legend>
                  {entry.copies.map((copy) => (
                    <label key={copy.id} className="flex min-h-12 cursor-pointer items-start gap-3 rounded-xl border-2 border-[var(--ik-accent-border)] p-3">
                      <input
                        type="radio"
                        name={`archived-pantry-copy-${entry.id}`}
                        value={copy.id}
                        checked={selectedArchivedCopy?.scope === activeScope
                          && selectedArchivedCopy.archiveId === entry.id && selectedArchivedCopy.copyId === copy.id}
                        onChange={() => setSelectedArchivedCopy({ scope: activeScope, archiveId: entry.id, copyId: copy.id })}
                        className="mt-1 h-5 w-5 accent-[var(--ik-yolk)]"
                      />
                      <span className="min-w-0">
                        <span className="block font-bold">{copy.label}</span>
                        <span className="block text-sm leading-relaxed">{pantryCopySummary(copy)}</span>
                      </span>
                    </label>
                  ))}
                  <button
                    type="button"
                    onClick={() => void handleArchivedPantryRecovery(entry.id)}
                    disabled={selectedArchivedCopy?.scope !== activeScope || selectedArchivedCopy.archiveId !== entry.id}
                    className="min-h-11 rounded-full border border-[var(--ik-accent-border-2)] bg-[var(--ik-surface)] px-4 py-2 font-semibold text-[var(--ik-warn-ink)] enabled:hover:bg-[var(--ik-yolk-soft)] disabled:cursor-not-allowed disabled:opacity-50 sm:col-span-2 sm:w-fit"
                  >
                    Ripristina copia archiviata
                  </button>
                </fieldset>
              ))}
              {visibleArchiveRecoveryError !== null && <p role="status" className="font-semibold text-[var(--ik-warn-ink)]">{visibleArchiveRecoveryError}</p>}
            </div>
          </details>
        )}

        {/* Ideas section */}
        <details className="ik-disclosure ik-disclosure--ideas mt-7 rounded-[var(--ik-radius-panel)] border border-[var(--ik-basil)] bg-[var(--ik-sage)] p-4 sm:p-5">
          <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 flex-wrap">
            <span className="whitespace-nowrap font-semibold text-[var(--ik-basil-dark)]">Idee da aggiungere</span>
          </summary>
          <div className="border-t border-[var(--ik-accent-border)] pt-4">
            <IngredientSuggestions
              ingredients={suggestedIngredients}
              onAdd={handleSuggestedIngredient}
              onDismiss={dismissIngredientSuggestion}
              onRefresh={refreshIngredientSuggestions}
              showEmptyState={dismissedIngredientSuggestionIds.length > 0}
            />
          </div>
        </details>

        {/* Diet & Lots section */}
        <details className="ik-disclosure mt-4 rounded-[var(--ik-radius-panel)] border border-[var(--ik-border)] bg-[var(--ik-surface)] p-4 sm:p-5">
          <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3">
            <span className="font-semibold text-[var(--ik-ink)]">Preferenze e scadenze</span>
          </summary>
          <div className="mt-4 space-y-5 border-t border-[var(--ik-border)] pt-4">
            <DietFiltersPanel profile={dietProfile} onChange={setDietProfile} onReset={resetDietProfile} />
            {pantryItems.length > 0 && (
              <PantryLotsPanel ingredients={pantryItems} lots={pantryLots} onAddLot={addPantryLot} onRemoveLot={removePantryLot} onRestoreLot={restorePantryLot} onUpdateLot={updatePantryLot} />
            )}
            <StaplesPanel stapleIds={stapleIds} onToggle={toggleStaple} />
          </div>
        </details>

        {/* Quick add feedback toast */}
        {quickAddFeedback && (
          <QuickAddFeedback
            message={quickAddFeedback.message}
            onDismiss={() => {
              clearTimeout(quickAddFeedback.timeoutId);
              setQuickAddFeedback(null);
            }}
          />
        )}
      </main>
    </PantryDarkModeProvider>
  );
}

// Import at the end to avoid circular dependency issues
import { getAllIngredients } from '@ikuck/shared/ingredients';
import IngredientSuggestions from '../components/pantry/IngredientSuggestions';
import PantryLotsPanel from '../components/pantry/PantryLotsPanel';
import StaplesPanel from '../components/pantry/StaplesPanel';