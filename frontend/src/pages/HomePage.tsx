import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { X } from 'lucide-react';
import { Link } from 'react-router-dom';
import AiRecipePanel from '../components/ai/AiRecipePanel';
import { generateRecipeFromPantry, saveAiRecipe, type GenerateRecipeFromPantryResponse } from '../ai/aiRecipeApi';
import { ApiClientError } from '../api/apiClient';
import {
  createAiRecipeCollectionOwner,
  isCurrentAiRecipeCollectionOwner,
  isSameAiRecipeCollectionOwner,
  type AiRecipeCollectionOwner,
} from '../ai/aiRecipeOwnership';
import type { GeneratedRecipe } from '@ikuck/shared/contracts';
import { createSeededRandom, findRecipeSuggestions } from '../domain/suggestions';
import { GenerateCandidatePreview, IngredientReviewSummary } from '../components/ai/GenerateCandidatePreview';
import { RECIPES } from '../domain/recipes';
import { toDiaryPantryRecipe } from '../domain/diaryRecipes';
import { aggregatePantryLots } from '../domain/pantryLots';
import type { RecipeSuggestion } from '../domain/types';
import { hydratePantryStore, usePantryStore } from '../store/localPantryStore';
import QuickAddIngredientsDialog from '../components/pantry/QuickAddIngredientsDialog';
import IngredientChip from '../components/pantry/IngredientChip';
import { useDietProfileStore } from '../store/dietProfileStore';
import { useActivityStore } from '../store/activityStore';
import { useShoppingListStore } from '../store/shoppingListStore';
import { hydrateDinnerDiaryStore, useDinnerDiaryStore } from '../store/dinnerDiaryStore';
import { getActiveDataScope, subscribeActiveDataScope, type SyncScope } from '../sync/scopeContext';
import { useAuthStore } from '../auth/authStore';
import {
  persistenceDomains,
  retryPersistence,
  usePersistenceStatusStore,
  isPantrySnapshotConflictError,
  isPantrySnapshotConflictBackupError,
  type PersistenceDomain,
  type PersistenceState,
} from '../store/persistenceStatusStore';
import { ChefProposal, ChefConfirmation, ChefEmptyState, ChefDarkModeProvider } from '../components/chef';
import { useChefProposals } from '../hooks/useChefProposals';

const persistenceLabels: Record<PersistenceDomain, string> = {
  pantry: 'dispensa',
  'shopping-list': 'lista della spesa',
  activity: 'attività',
  diet: 'preferenze alimentari',
};

const blockingPersistenceStates: readonly PersistenceState[] = ['memory-only', 'sync-error'];

const isPantryConflictForScope = (error: unknown, scope: SyncScope): boolean => (
  isPantrySnapshotConflictError(error)
    && typeof error === 'object'
    && error !== null
    && 'scope' in error
    && error.scope === scope
);

export default function HomePage() {
  const hasHydrated = usePantryStore((state) => state.hasHydrated);
  const [hasSearched, setHasSearched] = useState(false);
  const [allowOneMissing, setAllowOneMissing] = useState(false);
  const [searchedAllowOneMissing, setSearchedAllowOneMissing] = useState(false);
  const [varietySeed] = useState(0);
  const [suggestions, setSuggestions] = useState<RecipeSuggestion[]>([]);
  const [focusResultsTitle, setFocusResultsTitle] = useState(false);
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const addDialogTriggerRef = useRef<HTMLButtonElement>(null);
  const generateButtonRef = useRef<HTMLButtonElement>(null);
  const recipeDialogRef = useRef<HTMLDialogElement>(null);
  const recipeDialogTitleRef = useRef<HTMLHeadingElement>(null);
  const dialogScopeRef = useRef(getActiveDataScope());
  const closeQuickAdd = useCallback(() => {
    setQuickAddOpen(false);
    window.requestAnimationFrame(() => addDialogTriggerRef.current?.focus());
  }, []);
  const resultsTitleRef = useRef<HTMLHeadingElement>(null);
  const pantryItems = usePantryStore((state) => state.pantryItems);
  const addIngredients = usePantryStore((state) => state.addIngredients);
  const removeIngredient = usePantryStore((state) => state.removeIngredient);
  const pantryLots = usePantryStore((state) => state.pantryLots);
  const stapleIds = usePantryStore((state) => state.stapleIds);
  const dietProfile = useDietProfileStore((state) => state.profile);
  const events = useActivityStore((state) => state.events);
  const recordCookEvent = useActivityStore((state) => state.recordCookEvent);
  const [confirmMessage, setConfirmMessage] = useState<string | null>(null);
  const preferences = useActivityStore((state) => state.preferences);
  const addMissingRecipeIngredients = useShoppingListStore((state) => state.addMissingRecipeIngredients);
  const diaryHasHydrated = useDinnerDiaryStore((state) => state.hasHydrated);
  const savedDiaryRecipes = useDinnerDiaryStore((state) => state.recipes);
  const activeScope = useSyncExternalStore(
    (listener) => subscribeActiveDataScope(() => listener()),
    getActiveDataScope,
    getActiveDataScope,
  );
  const diaryRecipes = useMemo(() => savedDiaryRecipes
    .filter((recipe) => recipe.scope === activeScope)
    .map(toDiaryPantryRecipe), [activeScope, savedDiaryRecipes]);
  const searchableRecipes = useMemo(() => [...RECIPES, ...diaryRecipes], [diaryRecipes]);
  const persistenceStatuses = usePersistenceStatusStore((state) => state.statuses);
  const user = useAuthStore((state) => state.user);
  const csrfToken = useAuthStore((state) => state.csrfToken);
  const verified = user !== null && user.emailVerifiedAt.trim().length > 0 && csrfToken !== null;
  const currentAiOwner = useMemo(
    () => createAiRecipeCollectionOwner(user?.id ?? null, verified, csrfToken, activeScope),
    [activeScope, csrfToken, user?.id, verified],
  );

  const [generationResult, setGenerationResult] = useState<{
    owner: AiRecipeCollectionOwner;
    requestId: number;
    response: GenerateRecipeFromPantryResponse;
  } | null>(null);
  const [generationError, setGenerationError] = useState<{
    owner: AiRecipeCollectionOwner;
    requestId: number;
    message: string;
  } | null>(null);
  const [generationOperation, setGenerationOperation] = useState<{
    owner: AiRecipeCollectionOwner;
    requestId: number;
  } | null>(null);
  const [saveOperation, setSaveOperation] = useState<{
    owner: AiRecipeCollectionOwner;
    requestId: number;
    candidateRequestId: number;
  } | null>(null);
  const [savedRecipeUpdate, setSavedRecipeUpdate] = useState<{
    owner: AiRecipeCollectionOwner;
    recipe: GeneratedRecipe;
  } | null>(null);
  const ownerEpochRef = useRef({ owner: currentAiOwner, epoch: 0 });
  const generationRequestIdRef = useRef(0);
  const saveRequestIdRef = useRef(0);
  const candidateSaveRef = useRef<{
    requestId: number;
    owner: AiRecipeCollectionOwner;
    recipe: GeneratedRecipe;
  } | null>(null);
  const mountedRef = useRef(false);

  const refreshCurrentAiOwner = useCallback(() => {
    const { user: currentUser, csrfToken: currentCsrfToken } = useAuthStore.getState();
    const currentVerified = currentUser !== null
      && currentUser.emailVerifiedAt.trim().length > 0
      && currentCsrfToken !== null;
    const nextOwner = createAiRecipeCollectionOwner(
      currentUser?.id ?? null,
      currentVerified,
      currentCsrfToken,
      getActiveDataScope(),
    );
    const previous = ownerEpochRef.current;
    const sameOwner = (previous.owner === null && nextOwner === null)
      || isSameAiRecipeCollectionOwner(previous.owner, nextOwner);
    if (sameOwner) return;

    ownerEpochRef.current = { owner: nextOwner, epoch: previous.epoch + 1 };
    generationRequestIdRef.current += 1;
    saveRequestIdRef.current += 1;
    candidateSaveRef.current = null;
    setGenerationResult(null);
    setGenerationError(null);
    setGenerationOperation(null);
    setSaveOperation(null);
    setSavedRecipeUpdate(null);
  }, []);

  useLayoutEffect(() => {
    const unsubscribeAuth = useAuthStore.subscribe(() => refreshCurrentAiOwner());
    const unsubscribeScope = subscribeActiveDataScope(() => refreshCurrentAiOwner());
    refreshCurrentAiOwner();
    return () => {
      unsubscribeAuth();
      unsubscribeScope();
    };
  }, [refreshCurrentAiOwner]);

  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      ownerEpochRef.current = { ...ownerEpochRef.current, epoch: ownerEpochRef.current.epoch + 1 };
      generationRequestIdRef.current += 1;
      saveRequestIdRef.current += 1;
    };
  }, []);

  const visibleGenerationResult = generationResult !== null
    && generationResult.requestId === generationRequestIdRef.current
    && isSameAiRecipeCollectionOwner(generationResult.owner, currentAiOwner)
    ? generationResult
    : null;
  const generateCandidate = visibleGenerationResult?.response ?? null;
  const generateError = generationError !== null
    && generationError.requestId === generationRequestIdRef.current
    && isSameAiRecipeCollectionOwner(generationError.owner, currentAiOwner)
    ? generationError.message
    : null;
  const isRecipeDialogOpen = generateCandidate?.kind === 'candidate' || generateError !== null;
  const isGenerating = generationOperation !== null
    && generationOperation.requestId === generationRequestIdRef.current
    && isSameAiRecipeCollectionOwner(generationOperation.owner, currentAiOwner);
  const isSavingRecipe = saveOperation !== null
    && visibleGenerationResult !== null
    && saveOperation.requestId === saveRequestIdRef.current
    && saveOperation.candidateRequestId === visibleGenerationResult.requestId
    && isSameAiRecipeCollectionOwner(saveOperation.owner, currentAiOwner);

  useLayoutEffect(() => {
    if (!isRecipeDialogOpen) return;
    const dialog = recipeDialogRef.current;
    if (dialog === null) return;
    const trigger = generateButtonRef.current;
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
    recipeDialogTitleRef.current?.focus();

    return () => {
      if (dialog.open && typeof dialog.close === 'function') dialog.close();
      else dialog.removeAttribute('open');
      window.requestAnimationFrame(() => {
        if (trigger?.isConnected) trigger.focus();
      });
    };
  }, [isRecipeDialogOpen]);

  const persistenceIssue = persistenceDomains
    .map((domain) => ({ domain, status: persistenceStatuses[domain] }))
    .filter(({ domain, status }) => !(domain === 'pantry'
      && isPantrySnapshotConflictError(status.error)
      && !isPantryConflictForScope(status.error, activeScope)))
    .find(({ status }) => blockingPersistenceStates.includes(status.state));
  const malformedPantryBackup = persistenceIssue?.domain === 'pantry'
    && isPantrySnapshotConflictBackupError(persistenceIssue.status.error);
  const pantryConflict = persistenceIssue?.domain === 'pantry'
    && isPantrySnapshotConflictError(persistenceIssue.status.error);
  const pantryConflictCopyCount = pantryConflict
    && typeof persistenceIssue.status.error === 'object'
    && persistenceIssue.status.error !== null
    && 'copies' in persistenceIssue.status.error
    && Array.isArray(persistenceIssue.status.error.copies)
    ? persistenceIssue.status.error.copies.length
    : 0;
  const hasRecoverablePantryConflict = pantryConflict && !malformedPantryBackup && pantryConflictCopyCount > 0;

  const availableIngredientIds = useMemo(
    () => [...pantryItems.map((item) => item.id), ...stapleIds],
    [pantryItems, stapleIds],
  );
  const quantitySummaries = useMemo(
    () => aggregatePantryLots(pantryLots),
    [pantryLots],
  );
  const calculatedSuggestions = useMemo(() => {
    if (!hasSearched) return [];
    return findRecipeSuggestions({
      recipes: searchableRecipes,
      availableIds: availableIngredientIds,
      allowOneMissing: searchedAllowOneMissing,
      quantitySummaries,
      dietProfile,
      events,
      preferences,
      random: createSeededRandom(varietySeed),
    });
  }, [availableIngredientIds, dietProfile, events, hasSearched, preferences, quantitySummaries, searchedAllowOneMissing, searchableRecipes, varietySeed]);

  useEffect(() => {
    if (quickAddOpen && dialogScopeRef.current !== activeScope) closeQuickAdd();
  }, [activeScope, closeQuickAdd, quickAddOpen]);

  const openQuickAdd = () => {
    dialogScopeRef.current = activeScope;
    setQuickAddOpen(true);
  };

  useEffect(() => {
    void hydratePantryStore();
    if (!useDinnerDiaryStore.getState().hasHydrated) void hydrateDinnerDiaryStore();
  }, []);

  useEffect(() => {
    if (hasSearched) setSuggestions(calculatedSuggestions);
  }, [calculatedSuggestions, hasSearched]);

  useEffect(() => {
    if (!focusResultsTitle || !hasSearched) return;
    resultsTitleRef.current?.focus();
    setFocusResultsTitle(false);
  }, [focusResultsTitle, hasSearched]);

  const hasPantryItems = pantryItems.length > 0;

  const handleNewSearch = useCallback(() => {
    setSuggestions([]);
    setHasSearched(false);
    setFocusResultsTitle(false);
  }, []);

  // Chef proposal flow (called unconditionally to satisfy React Hooks rules)
  const { currentProposal, isLastProposal, showConfirmation, showEmptyState, goToNext, goToConfirmation, confirm, backToProposal, newSearch } = useChefProposals({
    suggestions,
    onNewSearch: handleNewSearch,
    onConfirm: (suggestion, servings) => {
      // Add missing ingredients to shopping list
      addMissingSuggestionToShoppingList(suggestion);

      // Record the cooked dinner in activity history (pantry is not scaled here)
      void recordCookEvent(suggestion.recipe, servings, null);
      setConfirmMessage('Cena registrata. Nessun ingrediente della dispensa è stato scalato. Ricetta aggiunta alla cronologia.');

      // Save to dinner diary
      const scope = getActiveDataScope();
      const today = new Date().toISOString().split('T')[0];
      const entryId = useDinnerDiaryStore.getState().createEntry({
        date: today,
        text: suggestion.recipe.title,
        servings,
        note: null,
      });

      if (entryId) {
        const scopedEntry = useDinnerDiaryStore.getState().entries.find(
          (item) => item.scope === scope && item.value.id === entryId
        );

        if (scopedEntry) {
          const entry = scopedEntry.value;
          // Determine recipe link based on source
          const isDiaryRecipe = suggestion.recipe.source === 'diary' && suggestion.recipe.diary;
          const recipeLink = {
            recipeId: isDiaryRecipe
              ? suggestion.recipe.diary!.savedRecipeId
              : suggestion.recipe.id,
            title: suggestion.recipe.title,
            source: isDiaryRecipe ? 'diary' : 'catalog' as 'catalog' | 'diary',
          };

          const linkedEntry = {
            ...entry,
            recipes: [...entry.recipes, recipeLink],
            updatedAt: new Date().toISOString(),
          };

          useDinnerDiaryStore.getState().acceptLinkedEntry(
            scope,
            linkedEntry,
            recipeLink.recipeId,
            recipeLink.source
          );
        }
      }
    },
  });

  if (!hasHydrated || !diaryHasHydrated) {
    return (
      <main className="mx-auto flex min-h-screen w-full max-w-6xl items-center justify-center px-4 py-8 sm:px-6 lg:px-8">
        <p role="status" className="rounded-2xl border border-[var(--ik-border)] bg-[var(--ik-surface)] px-5 py-4 font-semibold text-[var(--ik-ink-muted)]">
          Caricamento delle tue ricette…
        </p>
      </main>
    );
  }

  const calculateSuggestions = (seed: number, extended: boolean): RecipeSuggestion[] => findRecipeSuggestions({
    recipes: searchableRecipes,
    availableIds: availableIngredientIds,
    allowOneMissing: extended,
    quantitySummaries,
    dietProfile,
    events,
    preferences,
    random: createSeededRandom(seed),
  });

  const search = (extended = allowOneMissing) => {
    setSearchedAllowOneMissing(extended);
    setSuggestions(calculateSuggestions(varietySeed, extended));
    setHasSearched(true);
    setFocusResultsTitle(true);
  };

  const tryExtended = () => {
    setAllowOneMissing(true);
    search(true);
  };

  const generateFromPantry = async () => {
    const owner = currentAiOwner;
    if (owner === null || !user || !csrfToken || isGenerating || !isCurrentAiRecipeCollectionOwner(owner)) return;
    const ownerEpoch = ownerEpochRef.current.epoch;
    const requestId = ++generationRequestIdRef.current;
    candidateSaveRef.current = null;
    const isCurrentGeneration = (): boolean => mountedRef.current
      && ownerEpochRef.current.epoch === ownerEpoch
      && generationRequestIdRef.current === requestId
      && isSameAiRecipeCollectionOwner(ownerEpochRef.current.owner, owner)
      && isCurrentAiRecipeCollectionOwner(owner);

    saveRequestIdRef.current += 1;
    setSaveOperation(null);
    setGenerationOperation({ owner, requestId });
    setGenerationError(null);
    setGenerationResult(null);
    try {
      const ingredientNames = pantryItems.map((item) => item.label).filter(Boolean);
      if (ingredientNames.length === 0) {
        if (isCurrentGeneration()) {
          setGenerationError({ owner, requestId, message: 'Aggiungi almeno un ingrediente alla dispensa prima di generare una ricetta.' });
        }
        return;
      }
      const response = await generateRecipeFromPantry({
        ingredients: ingredientNames,
        dietProfile: {
          diet: dietProfile.diet,
          excludedAllergens: dietProfile.excludedAllergens,
          nutrition: dietProfile.nutrition,
        },
      }, owner.sessionTokenIdentity);
      if (!isCurrentGeneration()) return;
      setGenerationResult({ owner, requestId, response });
    } catch (error) {
    if (!isCurrentGeneration()) return;
    if (error instanceof ApiClientError) {
      setGenerationError({
        owner,
        requestId,
        message: error.code === 'ai_generations_disabled'
          ? 'Le generazioni AI sono temporaneamente disabilitate. Riprova più tardi.'
          : error.status === 429
            ? 'Hai raggiunto il limite giornaliero di generazioni. Il limite si resetta a mezzanotte UTC: riprova domani.'
            : 'Impossibile generare la ricetta in questo momento.',
      });
    } else {
      setGenerationError({ owner, requestId, message: 'Impossibile generare la ricetta in questo momento.' });
    }
    } finally {
      if (isCurrentGeneration()) setGenerationOperation(null);
    }
  };

  const saveGeneratedRecipe = async () => {
    const result = visibleGenerationResult;
    if (currentAiOwner === null
      || result === null
      || result.response.kind !== 'candidate'
      || isSavingRecipe
      || !isCurrentAiRecipeCollectionOwner(result.owner)) return;
    const { recipe: draft } = result.response;
    const owner = result.owner;
    const ownerEpoch = ownerEpochRef.current.epoch;
    const saveRequestId = ++saveRequestIdRef.current;
    const isCurrentSave = (): boolean => mountedRef.current
      && ownerEpochRef.current.epoch === ownerEpoch
      && saveRequestIdRef.current === saveRequestId
      && generationRequestIdRef.current === result.requestId
      && isSameAiRecipeCollectionOwner(ownerEpochRef.current.owner, owner)
      && isCurrentAiRecipeCollectionOwner(owner);
    const cachedCandidateSave = candidateSaveRef.current;
    let generatedRecipe: GeneratedRecipe;
    if (cachedCandidateSave !== null
      && cachedCandidateSave.requestId === result.requestId
      && isSameAiRecipeCollectionOwner(cachedCandidateSave.owner, owner)) {
      generatedRecipe = cachedCandidateSave.recipe;
    } else {
      const now = new Date().toISOString();
      generatedRecipe = {
        ...draft,
        id: crypto.randomUUID(),
        source: 'ai',
        createdAt: now,
        updatedAt: now,
      };
      candidateSaveRef.current = { requestId: result.requestId, owner, recipe: generatedRecipe };
    }
    setSaveOperation({ owner, requestId: saveRequestId, candidateRequestId: result.requestId });
    setGenerationError(null);
    try {
      const savedRecipe = await saveAiRecipe(generatedRecipe, owner.sessionTokenIdentity);
      if (!isCurrentSave()) return;
      setSavedRecipeUpdate({ owner, recipe: savedRecipe });
      if (candidateSaveRef.current?.requestId === result.requestId
        && isSameAiRecipeCollectionOwner(candidateSaveRef.current.owner, owner)) {
        candidateSaveRef.current = null;
      }
      setGenerationResult((current) => current?.requestId === result.requestId
        && isSameAiRecipeCollectionOwner(current.owner, owner)
        ? null
        : current);
    } catch (error) {
      if (!isCurrentSave()) return;
      if (error instanceof ApiClientError) {
        setGenerationError({
          owner,
          requestId: result.requestId,
          message: error.status === 429 ? 'Hai raggiunto il limite giornaliero di salvataggi.' : 'Impossibile salvare la ricetta.',
        });
      } else {
        setGenerationError({ owner, requestId: result.requestId, message: 'Impossibile salvare la ricetta.' });
      }
    } finally {
      if (isCurrentSave()) setSaveOperation(null);
    }
  };

  const discardGeneratedRecipe = () => {
    if (isSavingRecipe) return;
    generationRequestIdRef.current += 1;
    saveRequestIdRef.current += 1;
    candidateSaveRef.current = null;
    setGenerationResult(null);
    setGenerationError(null);
    setGenerationOperation(null);
    setSaveOperation(null);
  };

  const handleRecipeDialogKeyDown = (event: ReactKeyboardEvent<HTMLDialogElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      discardGeneratedRecipe();
      return;
    }
    if (event.key !== 'Tab') return;

    const dialog = recipeDialogRef.current;
    if (dialog === null) return;
    const focusableElements = Array.from(dialog.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ));
    const first = focusableElements[0];
    const last = focusableElements[focusableElements.length - 1];
    const currentIndex = focusableElements.indexOf(document.activeElement as HTMLElement);
    if (first === undefined || last === undefined) {
      event.preventDefault();
      recipeDialogTitleRef.current?.focus();
    } else if (event.shiftKey && currentIndex <= 0) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (currentIndex === -1 || currentIndex === focusableElements.length - 1)) {
      event.preventDefault();
      first.focus();
    }
  };

  const addMissingSuggestionToShoppingList = (suggestion: RecipeSuggestion) => {
    addMissingRecipeIngredients(suggestion.recipe, availableIngredientIds);
  };

  const noneAvailable = generateCandidate?.kind === 'none_available' ? generateCandidate : null;
  const candidate = generateCandidate?.kind === 'candidate' ? generateCandidate : null;

  const showProposalFlow = hasSearched && suggestions.length > 0;

  return (
    <main id="main-content" className="ik-page ik-kitchen-page mx-auto min-h-screen w-full max-w-6xl px-4 pb-8 pt-5 sm:px-6 sm:pt-8 lg:px-8">
      <header className="ik-page-intro mb-5 max-w-2xl sm:mb-6">
        <h1>Cucina viva</h1>
        <p className="mt-3 max-w-xl text-base text-[var(--ik-ink-muted)]">Dimmi cosa hai, ti dico cosa cucinare.</p>
      </header>

      {persistenceIssue !== undefined && (
        <div role="alert" className="mb-5 flex max-w-3xl flex-wrap items-center justify-between gap-3 rounded-[var(--ik-radius-panel)] border-2 border-[var(--ik-tomato)] bg-[var(--ik-tomato-soft)] px-4 py-3 text-[var(--ik-tomato)]">
          <p>
            {persistenceIssue.domain === 'pantry' && isPantrySnapshotConflictError(persistenceIssue.status.error)
              ? isPantrySnapshotConflictBackupError(persistenceIssue.status.error)
                ? 'Il backup della dispensa è stato conservato, ma i dati non sono leggibili. Non è disponibile alcuna copia sicura da scegliere; le modifiche e la sincronizzazione restano sospese.'
                : pantryConflictCopyCount === 1
                  ? 'La dispensa ha una copia recuperabile. È conservata; le scritture sono sospese finché non scegli una versione.'
                  : pantryConflictCopyCount > 1
                    ? `La dispensa ha ${pantryConflictCopyCount} copie recuperabili. Sono tutte conservate; le scritture sono sospese finché non scegli una versione.`
                    : 'La dispensa è in conflitto, ma non è disponibile una copia sicura da scegliere; le modifiche e la sincronizzazione restano sospese.'
              : persistenceIssue.status.state === 'memory-only'
                ? `Le modifiche alla ${persistenceLabels[persistenceIssue.domain]} sono disponibili solo in memoria.`
                : `La sincronizzazione della ${persistenceLabels[persistenceIssue.domain]} non è riuscita.`}
            {!pantryConflict && !malformedPantryBackup && <> {' '}Puoi riprovare quando vuoi.</>}
          </p>
          {hasRecoverablePantryConflict ? (
            <Link to="/pantry" className="inline-flex min-h-10 items-center rounded-full border border-[var(--ik-basil)] px-3 py-1.5 font-semibold text-[var(--ik-basil-dark)] hover:bg-[var(--ik-sage)]">Scegli una copia della dispensa</Link>
          ) : !pantryConflict && !malformedPantryBackup ? (
            <button type="button" onClick={() => void retryPersistence(persistenceIssue.domain)} className="min-h-10 rounded-full border border-[var(--ik-basil)] px-3 py-1.5 font-semibold text-[var(--ik-basil-dark)] hover:bg-[var(--ik-sage)]">Riprova</button>
          ) : null}
        </div>
      )}

      <div className="ik-kitchen-layout mt-4">
        <section aria-labelledby="pantry-summary-title" className="ik-pantry-workbench ik-surface space-y-3 rounded-[var(--ik-radius-panel)] p-4">
          <div>
            <h2 id="pantry-summary-title" className="text-2xl font-semibold text-[var(--ik-ink)]">{hasPantryItems ? 'Quello che hai' : 'Partiamo da cosa hai'}</h2>
            {hasPantryItems && (
              <p className="mt-1 text-sm text-[var(--ik-ink-muted)]">
                {`${pantryItems.length} ${pantryItems.length === 1 ? 'ingrediente' : 'ingredienti'}${activeScope.startsWith('house:') ? ' · Casa' : ''}`}
              </p>
            )}
          </div>
          {pantryItems.length > 0 ? (
            <ul aria-label="Ingredienti disponibili" className="ik-home-pantry-items flex flex-wrap gap-2">
              {pantryItems.map((item) => <IngredientChip key={item.id} item={item} onRemove={removeIngredient} />)}
            </ul>
          ) : (
            <p role="status" className="ik-empty px-4 py-3 text-sm text-[var(--ik-ink-muted)]">Nessun ingrediente ancora aggiunto.</p>
          )}
          <button
            ref={addDialogTriggerRef}
            type="button"
            onClick={openQuickAdd}
            className="ik-button-primary inline-flex min-h-12 w-full items-center justify-center px-6 py-3 text-base sm:w-auto"
          >Aggiungi ingredienti</button>
          {user !== null && user.emailVerifiedAt.trim().length > 0 && csrfToken !== null && (
            <button
              ref={generateButtonRef}
              type="button"
              onClick={generateFromPantry}
              disabled={isGenerating || pantryItems.length === 0}
              className="ik-button-secondary inline-flex min-h-12 w-full items-center justify-center px-6 py-3 text-base sm:w-auto disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isGenerating ? 'Generazione in corso…' : 'Genera ricetta da dispensa'}
            </button>
          )}
          {noneAvailable !== null && (
            <div role="status" className="w-full rounded-[var(--ik-radius-control)] bg-[var(--ik-mist)] px-4 py-3 text-sm text-[var(--ik-ink-muted)]">
              {noneAvailable.message}
              {noneAvailable.ingredientReview !== undefined && <IngredientReviewSummary review={noneAvailable.ingredientReview} />}
            </div>
          )}
          <div className="pt-2">
            <div className="flex items-center justify-between gap-3">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={allowOneMissing}
                  onChange={(e) => setAllowOneMissing(e.target.checked)}
                  disabled={!hasPantryItems}
                  className="ik-checkbox h-5 w-5"
                />
                <span className="text-sm font-medium text-[var(--ik-ink)]">Anche con 1 ingrediente in più</span>
              </label>
            </div>
            <button
              type="button"
              onClick={() => search(allowOneMissing)}
              disabled={!hasPantryItems}
              className="mt-3 ik-button-primary inline-flex min-h-12 w-full items-center justify-center px-6 py-3 text-base sm:w-auto disabled:cursor-not-allowed disabled:opacity-50"
            >Trova ricette</button>
          </div>
          <Link to="/pantry" className="-ml-3 inline-flex min-h-11 items-center rounded-full px-3 py-2 font-semibold text-[var(--ik-ink)] underline decoration-[var(--ik-border-strong)] underline-offset-4 hover:bg-[var(--ik-mist)]">Apri tutta la dispensa</Link>
        </section>

        {confirmMessage !== null && (
          <p role="status" className="mt-4 rounded-[var(--ik-radius-control)] bg-[var(--ik-sage)] px-4 py-3 text-sm font-semibold text-[var(--ik-basil-dark)]">{confirmMessage}</p>
        )}

        {showProposalFlow && (
          <ChefDarkModeProvider>
            {showEmptyState && (
              <ChefEmptyState onNewSearch={newSearch} />
            )}
            {showConfirmation && currentProposal && (
              <ChefConfirmation
                suggestion={currentProposal}
                onConfirm={confirm}
                onBack={backToProposal}
                availableIngredientIds={availableIngredientIds}
              />
            )}
            {!showConfirmation && !showEmptyState && currentProposal && (
              <ChefProposal
                suggestion={currentProposal}
                onScarta={goToNext}
                onTieni={goToConfirmation}
                isLastProposal={isLastProposal}
              />
            )}
          </ChefDarkModeProvider>
        )}

        {!showProposalFlow && hasSearched && suggestions.length === 0 && (
          <div className="ik-empty rounded-[var(--ik-radius-panel)] p-6 mt-4">
            <h3 className="text-xl font-semibold text-[var(--ik-ink)]">Nessuna ricetta pronta con questi ingredienti</h3>
            {!allowOneMissing ? (
              <button type="button" onClick={tryExtended} className="ik-button-primary mt-4 min-h-11 px-5 py-2">Prova con 1 ingrediente in più</button>
            ) : (
              <div className="mt-3">
                <p className="text-[var(--ik-ink-muted)]">Aggiungi altri ingredienti in Dispensa.</p>
                <Link to="/pantry" className="ik-button-secondary mt-3 inline-flex min-h-11 items-center px-5 py-2">Gestisci la dispensa</Link>
              </div>
            )}
          </div>
        )}
      </div>

      {user !== null && user.emailVerifiedAt.trim().length > 0 && csrfToken !== null && (
        <section aria-labelledby="ai-recipes-title" className="mt-6">
          <AiRecipePanel
            ingredients={pantryItems.map((item) => item.label)}
            dietProfile={dietProfile}
            user={user}
            csrfToken={csrfToken}
            savedRecipeUpdate={savedRecipeUpdate}
          />
        </section>
      )}

      <QuickAddIngredientsDialog
        open={quickAddOpen}
        scope={activeScope}
        onClose={closeQuickAdd}
        onAdd={addIngredients}
      />

      {(candidate !== null || generateError !== null) && (
        <div className="ik-modal-backdrop fixed inset-0 z-50 grid place-items-center p-4">
          <dialog
            ref={recipeDialogRef}
            aria-modal="true"
            aria-labelledby="generated-recipe-dialog-title"
            className="ik-modal-surface ik-generated-recipe-dialog m-auto flex max-h-[calc(100dvh-2rem)] w-full max-w-xl flex-col overflow-hidden rounded-[var(--ik-radius-panel)] p-5 sm:p-6"
            onCancel={(event) => {
              event.preventDefault();
              discardGeneratedRecipe();
            }}
            onKeyDown={handleRecipeDialogKeyDown}
          >
            <div className="mb-4 flex shrink-0 items-start justify-between gap-4 border-b border-[var(--ik-border)] pb-3">
              <h2 id="generated-recipe-dialog-title" ref={recipeDialogTitleRef} tabIndex={-1} className="text-xl font-bold text-[var(--ik-ink)]">
                {candidate !== null ? 'Anteprima ricetta' : 'Generazione non riuscita'}
              </h2>
              <button
                type="button"
                onClick={discardGeneratedRecipe}
                disabled={isSavingRecipe}
                aria-label={candidate !== null ? 'Scarta anteprima' : 'Chiudi'}
                className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-xl border border-[var(--ik-border)] text-[var(--ik-ink)] hover:bg-[var(--ik-mist)] disabled:cursor-not-allowed disabled:opacity-50"
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>
            {generateError !== null && (
              <div role="alert" className="mb-4 shrink-0 rounded-xl border border-[var(--ik-tomato)] bg-[var(--ik-tomato-soft)] p-3 text-sm text-[var(--ik-tomato)]">
                {generateError}
              </div>
            )}
            {candidate !== null && (
              <GenerateCandidatePreview recipe={candidate.recipe} ingredientReview={candidate.ingredientReview} onSave={saveGeneratedRecipe} onDiscard={discardGeneratedRecipe} isSaving={isSavingRecipe} />
            )}
          </dialog>
        </div>
      )}
    </main>
  );
}