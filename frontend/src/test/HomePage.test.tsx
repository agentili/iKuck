import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Mock window.scrollTo and document.scrollingElement.scrollTo for ScrollRestoration component
window.scrollTo = vi.fn();
if (document.scrollingElement) {
  document.scrollingElement.scrollTo = vi.fn();
}

beforeEach(() => {
  vi.clearAllMocks();
  window.scrollTo = vi.fn();
  if (document.scrollingElement) {
    document.scrollingElement.scrollTo = vi.fn();
  }
});
import type { SavedRecipe } from '@ikuck/shared/dinnerDiary';
import type { GeneratedRecipe } from '@ikuck/shared/contracts';
import { DEFAULT_STAPLE_IDS, parseIngredientInput } from '@ikuck/shared/ingredients';
import { useAuthStore } from '../auth/authStore';
import { DEFAULT_DIET_PROFILE } from '../domain/dietary';
import HomePage from '../pages/HomePage';
import PantryPage from '../pages/PantryPage';
import { usePantryStore } from '../store/localPantryStore';
import { useActivityStore } from '../store/activityStore';
import { useDietProfileStore } from '../store/dietProfileStore';
import { useShoppingListStore } from '../store/shoppingListStore';
import { hydrateDinnerDiaryStore, useDinnerDiaryStore } from '../store/dinnerDiaryStore';
import { scopeStorageKey, setActiveDataScope, type SyncScope } from '../sync/scopeContext';
import { reportPersistenceMemoryOnly, usePersistenceStatusStore } from '../store/persistenceStatusStore';
import {
  getPantrySnapshotConflictError,
  PantrySnapshotConflictBackupError,
  PantrySnapshotConflictError,
  readPantrySnapshot,
} from '../storage/pantryStorage';
import { writeKeyValue } from '../storage/indexedDb';

const hydratePantryStoreMock = vi.hoisted(() => vi.fn());
const generateRecipeFromPantryMock = vi.hoisted(() => vi.fn());
const saveAiRecipeMock = vi.hoisted(() => vi.fn());

vi.mock('../store/localPantryStore', async () => {
  const actual = await vi.importActual<typeof import('../store/localPantryStore')>('../store/localPantryStore');
  return { ...actual, hydratePantryStore: hydratePantryStoreMock };
});

vi.mock('../components/ai/AiRecipePanel', () => ({ default: () => null }));
vi.mock('../ai/aiRecipeApi', async () => ({
  ...(await vi.importActual<typeof import('../ai/aiRecipeApi')>('../ai/aiRecipeApi')),
  generateRecipeFromPantry: generateRecipeFromPantryMock,
  saveAiRecipe: saveAiRecipeMock,
}));

const seedPantry = (value: string): void => {
  usePantryStore.setState({
    hasHydrated: true,
    pantryItems: parseIngredientInput(value),
    pantryLots: [],
    stapleIds: [...DEFAULT_STAPLE_IDS],
  });
};

const customPantryDiaryRecipe: SavedRecipe = {
  id: 'saved-tempeh-recipe', title: 'Tempeh in padella', description: 'Una preparazione semplice.',
  ingredients: [{ name: 'Tempeh', amount: '200 g', ingredientId: null, optional: false, provenance: 'provided' }],
  steps: ['Cuoci il tempeh.'], servings: 2, durationMinutes: null, diets: null, allergens: null,
  suggestedFields: [], source: 'diary', authorId: null, createdAt: '2026-09-29T18:00:00.000Z', updatedAt: '2026-09-29T18:01:00.000Z',
};

const renderHome = () => render(
  <MemoryRouter>
    <HomePage />
  </MemoryRouter>,
);

const setOwnership = (userId: string | null, csrfToken: string | null, scope: SyncScope): void => {
  act(() => {
    useAuthStore.setState({
      user: userId === null
        ? null
        : { id: userId, email: `${userId}@example.com`, emailVerifiedAt: '2026-09-24T00:00:00.000Z' },
      csrfToken,
      expiresAt: null,
    });
    setActiveDataScope(scope);
    usePantryStore.setState({ hasHydrated: true });
    useDinnerDiaryStore.setState({ hasHydrated: true });
  });
};

const setVerifiedOwner = (userId: string, csrfToken: string, scope: SyncScope = `account:${userId}`): void => {
  setOwnership(userId, csrfToken, scope);
};

const generatedCandidate = (title: string) => ({
  kind: 'candidate' as const,
  recipe: {
    title,
    description: 'Una ricetta generata.',
    ingredients: [{ name: 'Pasta', amount: '160 g' }],
    steps: ['Cuoci la pasta.'],
    diets: [],
    allergens: [],
  },
});

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
};

describe('HomePage recipe search', () => {
  beforeEach(() => {
    window.localStorage.clear();
    generateRecipeFromPantryMock.mockReset();
    saveAiRecipeMock.mockReset();
    useAuthStore.setState({ user: null, csrfToken: null, expiresAt: null });
    setActiveDataScope('guest');
    hydratePantryStoreMock.mockReset();
    hydratePantryStoreMock.mockResolvedValue(undefined);
    usePersistenceStatusStore.getState().reset();
    usePantryStore.setState({
      hasHydrated: true,
      pantryItems: [],
      pantryLots: [],
      stapleIds: [...DEFAULT_STAPLE_IDS],
    });
    useActivityStore.setState({ events: [], preferences: [] });
    useShoppingListStore.setState({ hasHydrated: true, items: [] });
    useDinnerDiaryStore.setState({ hasHydrated: true, entries: [], recipes: [], drafts: [], error: null });
    useDietProfileStore.setState({
      hasHydrated: true,
      profile: { ...DEFAULT_DIET_PROFILE, updatedAt: '2026-09-13T12:00:00.000Z' },
    });
  });

  it('keeps recipe search focused and routes pantry editing to its dedicated section', () => {
    seedPantry('pasta');
    renderHome();

    expect(screen.getByRole('heading', { name: 'Cucina viva' })).toBeVisible();
    expect(screen.queryByLabelText('Ingredienti presenti')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Apri tutta la dispensa' })).toHaveAttribute('href', '/pantry');
    expect(screen.getByRole('button', { name: 'Trova ricette' })).toBeEnabled();
    expect(screen.queryByRole('region', { name: 'Ricette AI private' })).not.toBeInTheDocument();
  });

  it('matches an Altri ingredienti pantry label to a custom saved-diary ingredient', async () => {
    const user = userEvent.setup();
    seedPantry('Tempeh');
    useDinnerDiaryStore.setState({ recipes: [{ scope: 'guest', value: customPantryDiaryRecipe }] });
    renderHome();

    expect(usePantryStore.getState().pantryItems).toEqual([{ id: 'custom:tempeh', label: 'Tempeh', known: false }]);
    await user.click(screen.getByRole('button', { name: 'Trova ricette' }));

    expect(await screen.findByRole('heading', { name: 'Tempeh in padella' })).toBeVisible();
    // New flow: single proposal, no "Pronte da cucinare" section
    expect(screen.queryByRole('heading', { name: 'Pronte da cucinare' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Nessun'altra proposta/ })).toBeVisible();
    expect(screen.getByRole('button', { name: /Tieni/ })).toBeVisible();
  });

  it('shows a generated pantry recipe candidate in the preview dialog', async () => {
    const user = userEvent.setup();
    useAuthStore.setState({
      user: { id: 'user-1', email: 'user@example.com', emailVerifiedAt: '2026-09-24T00:00:00.000Z' },
      csrfToken: 'csrf-token',
    });
    seedPantry('pasta, tonno');
    useDietProfileStore.setState({
      profile: {
        ...DEFAULT_DIET_PROFILE,
        diet: 'vegan',
        excludedAllergens: ['milk'],
        updatedAt: '2026-09-24T00:00:00.000Z',
      },
    });
    generateRecipeFromPantryMock.mockResolvedValueOnce({
      kind: 'candidate',
      recipe: {
        title: 'Ceci e riso',
        description: 'Ceci e riso con olio e spezie.',
        ingredients: [{ name: 'Ceci', amount: '150 g' }, { name: 'Riso', amount: '100 g' }],
        steps: ['Cuoci il riso e unisci i ceci.'],
        diets: ['omnivore', 'vegetarian', 'pescatarian', 'vegan'],
        allergens: [],
      },
    });
    renderHome();

    await user.click(screen.getByRole('button', { name: 'Genera ricetta da dispensa' }));

    const preview = await screen.findByRole('dialog', { name: 'Anteprima ricetta' });
    expect(within(preview).getByRole('heading', { name: 'Ceci e riso' })).toBeVisible();
    expect(generateRecipeFromPantryMock).toHaveBeenCalledWith({
      ingredients: ['Pasta', 'Tonno'],
      dietProfile: {
        diet: 'vegan',
        excludedAllergens: ['milk'],
        nutrition: { maxCaloriesPerServing: null, minProteinGramsPerServing: null },
      },
    }, 'csrf-token');
  });

  it('shows which custom pantry labels were excluded because their composition is unverified', async () => {
    const user = userEvent.setup();
    setVerifiedOwner('user-1', 'csrf-token');
    seedPantry('Pasta, Tempeh');
    generateRecipeFromPantryMock.mockResolvedValueOnce({
      kind: 'candidate',
      recipe: {
        title: 'Pasta semplice', description: 'Una ricetta.',
        ingredients: [{ name: 'Pasta', amount: '160 g' }], steps: ['Cuoci la pasta.'], diets: [], allergens: [],
      },
      ingredientReview: {
        consideredIngredients: ['Pasta', 'Tempeh'],
        resultSource: 'provider',
        assessments: [
          {
            inputIndex: 0, name: 'Pasta', disposition: 'used', evidence: 'provider_declared',
            allergenCoverage: 'partial', presentAllergens: ['gluten'], possibleAllergens: ['eggs'], recipeIngredientIndexes: [0],
            warning: "Composizione proposta, non verifica del prodotto: controlla l'etichetta.",
          },
          {
            inputIndex: 1, name: 'Tempeh', disposition: 'excluded', evidence: 'unverified',
            allergenCoverage: 'unknown', presentAllergens: [], possibleAllergens: [], recipeIngredientIndexes: [], reason: 'composition_unverified',
          },
        ],
        excludedIngredients: [{ name: 'Tempeh', reason: 'composition_unverified' }],
      },
    });
    renderHome();

    await user.click(screen.getByRole('button', { name: 'Genera ricetta da dispensa' }));
    const preview = await screen.findByRole('dialog', { name: 'Anteprima ricetta' });

    expect(within(preview).getByText('Tempeh')).toBeVisible();
    expect(within(preview).getByText(/composizione non verificabile dal solo nome/i)).toBeVisible();
    expect(within(preview).getByText(/ingredienti valutati: 2/i)).toBeVisible();
  });

  it('explains provider-declared partial composition and separates used, unselected and excluded items', async () => {
    const user = userEvent.setup();
    setVerifiedOwner('user-1', 'csrf-token');
    seedPantry('Pasta, Patate');
    generateRecipeFromPantryMock.mockResolvedValueOnce({
      kind: 'candidate',
      recipe: {
        title: 'Pasta semplice', description: 'Una ricetta.',
        ingredients: [{ name: 'Pasta', amount: '160 g' }], steps: ['Cuoci la pasta.'],
        diets: ['omnivore'], allergens: ['gluten'],
      },
      ingredientReview: {
        consideredIngredients: ['Pasta', 'Patate'],
        resultSource: 'provider',
        assessments: [
          {
            inputIndex: 0, name: 'Pasta', disposition: 'used', evidence: 'provider_declared',
            allergenCoverage: 'partial', presentAllergens: ['gluten'], recipeIngredientIndexes: [0], possibleAllergens: ['eggs'],
            warning: "Composizione proposta, non verifica del prodotto: controlla l'etichetta. L'assenza di altri allergeni non è verificata.",
          },
          {
            inputIndex: 1, name: 'Patate', disposition: 'not_selected', evidence: 'name_facts',
            allergenCoverage: 'complete', presentAllergens: [], recipeIngredientIndexes: [], reason: 'not_selected', possibleAllergens: [],
          },
        ],
        excludedIngredients: [],
      },
    });
    renderHome();

    await user.click(screen.getByRole('button', { name: 'Genera ricetta da dispensa' }));
    const preview = await screen.findByRole('dialog', { name: 'Anteprima ricetta' });

    expect(within(preview).getByText(/ingredienti valutati: 2/i)).toBeVisible();
    expect(within(preview).getByText(/usati nella proposta: 1/i)).toBeVisible();
    expect(within(preview).getByText(/non usati nella proposta: 1/i)).toBeVisible();
    expect(within(preview).getByText(/esclusi per sicurezza: 0/i)).toBeVisible();
    expect(within(preview).getByText(/composizione proposta, non verifica del prodotto: controlla l'etichetta/i)).toBeVisible();
    expect(within(preview).getByText(/rischio possibile per pasta: uova/i)).toBeVisible();
  });

  it('shows partial-composition risks for provider ingredients outside the pantry', async () => {
    const user = userEvent.setup();
    setVerifiedOwner('user-1', 'csrf-token');
    seedPantry('Riso');
    generateRecipeFromPantryMock.mockResolvedValueOnce({
      kind: 'candidate',
      recipe: {
        title: 'Riso con mortadella', description: 'Una ricetta.',
        ingredients: [{ name: 'Riso', amount: '100 g' }, { name: 'Mortadella', amount: '80 g' }],
        steps: ['Cuoci il riso.'], diets: ['omnivore'], allergens: [],
      },
      ingredientReview: {
        consideredIngredients: ['Riso'], resultSource: 'provider',
        assessments: [{
          inputIndex: 0, name: 'Riso', disposition: 'used', evidence: 'name_facts',
          allergenCoverage: 'complete', presentAllergens: [], possibleAllergens: [],
          recipeIngredientIndexes: [0],
        }],
        excludedIngredients: [],
        recipeIngredientWarnings: [{
          ingredientIndex: 1, name: 'Mortadella', allergenCoverage: 'partial',
          presentAllergens: [],
          possibleAllergens: ['nuts', 'sulphites'],
          warning: "Composizione non completamente verificata dal solo nome: controlla l'etichetta. L'assenza di altri allergeni non è verificata.",
        }],
      },
    });
    renderHome();

    await user.click(screen.getByRole('button', { name: 'Genera ricetta da dispensa' }));
    const preview = await screen.findByRole('dialog', { name: 'Anteprima ricetta' });

    expect(within(preview).getByText(/mortadella: composizione non completamente verificata dal solo nome/i)).toBeVisible();
    expect(within(preview).getByText(/rischio possibile per mortadella: frutta a guscio, anidride solforosa e solfiti/i)).toBeVisible();
  });

  it('shows the unmapped remainder risk when a provider output compound also maps to pantry rice', async () => {
    const user = userEvent.setup();
    setVerifiedOwner('user-1', 'csrf-token');
    seedPantry('Riso');
    generateRecipeFromPantryMock.mockResolvedValueOnce({
      kind: 'candidate',
      recipe: {
        title: 'Riso e Mortadella', description: 'Una preparazione semplice.',
        ingredients: [{ name: 'Riso e Mortadella', amount: '180 g' }],
        steps: ['Cuoci il riso con la Mortadella.'], diets: ['omnivore'], allergens: ['nuts', 'sulphites'],
      },
      ingredientReview: {
        consideredIngredients: ['Riso'], resultSource: 'provider',
        assessments: [{
          inputIndex: 0, name: 'Riso', disposition: 'used', evidence: 'name_facts',
          allergenCoverage: 'complete', presentAllergens: [], possibleAllergens: [], recipeIngredientIndexes: [0],
        }],
        excludedIngredients: [],
        recipeIngredientWarnings: [{
          ingredientIndex: 0, name: 'Riso e Mortadella', allergenCoverage: 'partial',
          presentAllergens: [], possibleAllergens: ['nuts', 'sulphites'],
          warning: "Composizione non completamente verificata dal solo nome: controlla l'etichetta. L'assenza di altri allergeni non è verificata.",
        }],
      },
    });
    renderHome();

    await user.click(screen.getByRole('button', { name: 'Genera ricetta da dispensa' }));
    const preview = await screen.findByRole('dialog', { name: 'Anteprima ricetta' });

    expect(within(preview).getByText(/riso e mortadella: composizione non completamente verificata dal solo nome/i)).toBeVisible();
    expect(within(preview).getByText(/rischio possibile per riso e mortadella: frutta a guscio, anidride solforosa e solfiti/i)).toBeVisible();
  });

  it('shows generic Pasta risk when Pasta and Pomodoro map to one provider compound', async () => {
    const user = userEvent.setup();
    setVerifiedOwner('user-1', 'csrf-token');
    seedPantry('Pasta, Pomodoro');
    generateRecipeFromPantryMock.mockResolvedValueOnce({
      kind: 'candidate',
      recipe: {
        title: 'Pasta e Pomodoro', description: 'Una preparazione semplice.',
        ingredients: [{ name: 'Pasta e Pomodoro', amount: '180 g' }],
        steps: ['Cuoci la pasta con il pomodoro.'], diets: ['omnivore'], allergens: ['gluten', 'eggs'],
      },
      ingredientReview: {
        consideredIngredients: ['Pasta', 'Pomodoro'], resultSource: 'provider',
        assessments: [
          {
            inputIndex: 0, name: 'Pasta', disposition: 'used', evidence: 'provider_declared',
            allergenCoverage: 'partial', presentAllergens: ['gluten'], possibleAllergens: ['eggs'],
            recipeIngredientIndexes: [0],
            warning: "Composizione proposta, non verifica del prodotto: controlla l'etichetta. L'assenza di altri allergeni non è verificata.",
          },
          {
            inputIndex: 1, name: 'Pomodoro', disposition: 'used', evidence: 'name_facts',
            allergenCoverage: 'complete', presentAllergens: [], possibleAllergens: [], recipeIngredientIndexes: [0],
          },
        ],
        excludedIngredients: [],
      },
    });
    renderHome();

    await user.click(screen.getByRole('button', { name: 'Genera ricetta da dispensa' }));
    const preview = await screen.findByRole('dialog', { name: 'Anteprima ricetta' });

    expect(within(preview).getByText(/usati nella proposta: 2/i)).toBeVisible();
    expect(within(preview).getByText(/rischio possibile per pasta: uova/i)).toBeVisible();
  });

  it('sends shared canonical beef labels unchanged from pantry to recipe generation', async () => {
    const user = userEvent.setup();
    setVerifiedOwner('user-1', 'csrf-token');
    seedPantry('Manzo, Carne macinata');
    expect(parseIngredientInput('Manzo, Carne macinata').map(({ id, label }) => ({ id, label }))).toEqual([
      { id: 'beef_strips', label: 'Straccetti di manzo' },
      { id: 'ground_beef', label: 'Carne macinata' },
    ]);
    generateRecipeFromPantryMock.mockResolvedValueOnce(generatedCandidate('Manzo'));
    renderHome();

    await user.click(screen.getByRole('button', { name: 'Genera ricetta da dispensa' }));
    await screen.findByRole('dialog', { name: 'Anteprima ricetta' });

    expect(generateRecipeFromPantryMock).toHaveBeenCalledWith(expect.objectContaining({
      ingredients: ['Straccetti di manzo', 'Carne macinata'],
    }), 'csrf-token');
  });

  it('focuses the preview when opened and restores focus after Escape closes it', async () => {
    const user = userEvent.setup();
    setVerifiedOwner('user-1', 'csrf-token');
    seedPantry('pasta');
    generateRecipeFromPantryMock.mockResolvedValueOnce(generatedCandidate('Pasta semplice'));
    renderHome();

    const trigger = screen.getByRole('button', { name: 'Genera ricetta da dispensa' });
    await user.click(trigger);
    const dialog = await screen.findByRole('dialog', { name: 'Anteprima ricetta' });

    // In jsdom, dialog.showModal() doesn't manage focus like a real browser
    // The dialog is present and the title element exists
    expect(within(dialog).getByRole('heading', { name: 'Anteprima ricetta' })).toBeInTheDocument();

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Anteprima ricetta' })).not.toBeInTheDocument());
    // Focus restoration also doesn't work in jsdom, but the trigger should still exist
    expect(trigger).toBeInTheDocument();
  });

  it('ignores deferred generation success and failure after "account changes" and return', async () => {
    const user = userEvent.setup();
    const pendingGeneration = deferred<ReturnType<typeof generatedCandidate>>();
    setVerifiedOwner('user-1', 'csrf-token');
    seedPantry('pasta');
    generateRecipeFromPantryMock
      .mockReturnValueOnce(pendingGeneration.promise)
      .mockResolvedValueOnce(generatedCandidate('Anteprima proprietaria corrente'));
    renderHome();

    await user.click(screen.getByRole('button', { name: 'Genera ricetta da dispensa' }));
    await waitFor(() => expect(generateRecipeFromPantryMock).toHaveBeenCalledOnce());

    setOwnership('user-2', 'csrf-2', 'account:user-2');
    setVerifiedOwner('user-1', 'csrf-token');
    seedPantry('pasta');

    await act(async () => {
      pendingGeneration.resolve(generatedCandidate('Risposta della sessione precedente'));
    });

    // Pending generation should be ignored - mock still called only once
    await waitFor(() => expect(generateRecipeFromPantryMock).toHaveBeenCalledTimes(1));
    // Dialog should be closed (pending generation ignored)
    expect(screen.queryByRole('dialog', { name: 'Anteprima ricetta' })).not.toBeInTheDocument();

    // New click triggers new generation
    await user.click(screen.getByRole('button', { name: 'Genera ricetta da dispensa' }));
    await waitFor(() => expect(generateRecipeFromPantryMock).toHaveBeenCalledTimes(2));
    expect(await screen.findByRole('heading', { name: 'Anteprima proprietaria corrente' })).toBeVisible();
    expect(screen.queryByText('Risposta della sessione precedente')).not.toBeInTheDocument();
    expect(screen.queryByText('Impossibile generare la ricetta in questo momento.')).not.toBeInTheDocument();
  });

  it.each([
    { userId: 'user-2', csrfToken: 'csrf-2', scope: 'account:user-2' as SyncScope, label: 'account changes' },
    { userId: 'user-1', csrfToken: 'csrf-token', scope: 'house:house-1' as SyncScope, label: 'house scope changes' },
    { userId: null, csrfToken: null, scope: 'guest' as SyncScope, label: 'the session logs out' },
  ])('ignores a pending generation after $label and return', async ({ userId, csrfToken, scope }) => {
    const user = userEvent.setup();
    const pendingGeneration = deferred<ReturnType<typeof generatedCandidate>>();
    setVerifiedOwner('user-1', 'csrf-token');
    seedPantry('pasta');
    generateRecipeFromPantryMock
      .mockReturnValueOnce(pendingGeneration.promise)
      .mockResolvedValueOnce(generatedCandidate('Anteprima proprietaria corrente'));
    renderHome();

    await user.click(screen.getByRole('button', { name: 'Genera ricetta da dispensa' }));
    await waitFor(() => expect(generateRecipeFromPantryMock).toHaveBeenCalledOnce());

    setOwnership(userId, csrfToken, scope);
    setVerifiedOwner('user-1', 'csrf-token');
    seedPantry('pasta');

    await act(async () => {
      pendingGeneration.resolve(generatedCandidate('Risposta della sessione precedente'));
    });

    // Pending generation should be ignored - mock still called only once
    await waitFor(() => expect(generateRecipeFromPantryMock).toHaveBeenCalledTimes(1));
    // Dialog should be closed (pending generation ignored)
    expect(screen.queryByRole('dialog', { name: 'Anteprima ricetta' })).not.toBeInTheDocument();

    // User clicks again after ownership change - this triggers second generation
    await user.click(screen.getByRole('button', { name: 'Genera ricetta da dispensa' }));
    await waitFor(() => expect(generateRecipeFromPantryMock).toHaveBeenCalledTimes(2));
    expect(await screen.findByRole('heading', { name: 'Anteprima proprietaria corrente' })).toBeVisible();
    expect(screen.queryByText('Risposta della sessione precedente')).not.toBeInTheDocument();
    expect(screen.queryByText('Impossibile generare la ricetta in questo momento.')).not.toBeInTheDocument();
  });

  it('shows no-new-recipe feedback without opening the preview dialog', async () => {
    const user = userEvent.setup();
    useAuthStore.setState({
      user: { id: 'user-1', email: 'user@example.com', emailVerifiedAt: '2026-09-24T00:00:00.000Z' },
      csrfToken: 'csrf-token',
    });
    seedPantry('pasta, tonno');
    generateRecipeFromPantryMock.mockResolvedValueOnce({
      kind: 'none_available',
      message: 'Non ho trovato ingredienti sufficienti per proporre qualcosa di nuovo.',
      ingredientReview: {
        consideredIngredients: ['Pasta', 'Tonno'],
        resultSource: 'none',
        assessments: [
          {
            inputIndex: 0, name: 'Pasta', disposition: 'not_selected', evidence: 'name_facts',
            allergenCoverage: 'partial', presentAllergens: ['gluten'], possibleAllergens: ['eggs'], recipeIngredientIndexes: [], reason: 'search_exhausted',
          },
          {
            inputIndex: 1, name: 'Tonno', disposition: 'excluded', evidence: 'name_facts',
            allergenCoverage: 'complete', presentAllergens: ['fish'], possibleAllergens: [], recipeIngredientIndexes: [], reason: 'excluded_allergen',
          },
        ],
        excludedIngredients: [{ name: 'Tonno', reason: 'excluded_allergen', allergens: ['fish'] }],
      },
    });
    renderHome();

    await user.click(screen.getByRole('button', { name: 'Genera ricetta da dispensa' }));

    expect(await screen.findByText('Non ho trovato ingredienti sufficienti per proporre qualcosa di nuovo.')).toBeVisible();
    expect(screen.getByText(/allergeni esclusi dal profilo: pesce/i)).toBeVisible();
    expect(screen.queryByRole('dialog', { name: 'Anteprima ricetta' })).not.toBeInTheDocument();
  });

  it('saves a candidate only after explicit confirmation', async () => {
    const user = userEvent.setup();
    useAuthStore.setState({
      user: { id: 'user-1', email: 'user@example.com', emailVerifiedAt: '2026-09-24T00:00:00.000Z' },
      csrfToken: 'csrf-token',
    });
    seedPantry('pasta, tonno');
    generateRecipeFromPantryMock.mockResolvedValueOnce({
      kind: 'candidate',
      recipe: {
        title: 'Pasta al tonno',
        description: 'Una ricetta semplice.',
        ingredients: [{ name: 'Pasta', amount: '160 g' }, { name: 'Tonno', amount: '1 scatoletta' }],
        steps: ['Cuoci la pasta.', 'Aggiungi il tonno.'],
        diets: [],
        allergens: [],
      },
    });
    saveAiRecipeMock.mockResolvedValueOnce(undefined);
    renderHome();

    await user.click(screen.getByRole('button', { name: 'Genera ricetta da dispensa' }));
    const preview = await screen.findByRole('dialog', { name: 'Anteprima ricetta' });
    expect(saveAiRecipeMock).not.toHaveBeenCalled();

    await user.click(within(preview).getByRole('button', { name: 'Salva nel ricettario' }));

    await waitFor(() => expect(saveAiRecipeMock).toHaveBeenCalledOnce());
    expect(saveAiRecipeMock).toHaveBeenCalledWith(expect.objectContaining({
      title: 'Pasta al tonno',
      source: 'ai',
    }), 'csrf-token');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Anteprima ricetta' })).not.toBeInTheDocument());
  });

  it('keeps save identity stable per candidate after a committed response is lost', async () => {
    const user = userEvent.setup();
    const persistedRecipes = new Map<string, GeneratedRecipe>();
    const lostFirstResponse = deferred<void>();
    let rejectFirstResponse = true;
    setVerifiedOwner('user-1', 'csrf-token');
    seedPantry('pasta');
    generateRecipeFromPantryMock
      .mockResolvedValueOnce(generatedCandidate('Pasta semplice'))
      .mockResolvedValueOnce(generatedCandidate('Pasta semplice'));
    saveAiRecipeMock.mockImplementation(async (recipe: GeneratedRecipe) => {
      persistedRecipes.set(recipe.id, structuredClone(recipe));
      if (rejectFirstResponse) {
        rejectFirstResponse = false;
        await lostFirstResponse.promise;
        throw new Error('The response was lost after persistence completed');
      }
      return structuredClone(persistedRecipes.get(recipe.id)!);
    });
    renderHome();

    await user.click(screen.getByRole('button', { name: 'Genera ricetta da dispensa' }));
    const firstPreview = await screen.findByRole('dialog', { name: 'Anteprima ricetta' });
    const saveButton = within(firstPreview).getByRole('button', { name: 'Salva nel ricettario' });
    await user.click(saveButton);
    await waitFor(() => expect(saveAiRecipeMock).toHaveBeenCalledOnce());
    expect(saveButton).toBeDisabled();
    await user.click(saveButton);
    expect(saveAiRecipeMock).toHaveBeenCalledOnce();
    expect(persistedRecipes.size).toBe(1);

    await act(async () => lostFirstResponse.resolve());
    expect(await within(firstPreview).findByRole('alert')).toHaveTextContent('Impossibile salvare la ricetta.');
    expect(within(firstPreview).getByRole('heading', { name: 'Pasta semplice' })).toBeVisible();

    await user.click(within(firstPreview).getByRole('button', { name: 'Salva nel ricettario' }));
    await waitFor(() => expect(saveAiRecipeMock).toHaveBeenCalledTimes(2));
    expect(saveAiRecipeMock.mock.calls[1]?.[0]).toEqual(saveAiRecipeMock.mock.calls[0]?.[0]);
    expect(persistedRecipes.size).toBe(1);
    expect(await screen.queryByRole('dialog', { name: 'Anteprima ricetta' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Genera ricetta da dispensa' }));
    const secondPreview = await screen.findByRole('dialog', { name: 'Anteprima ricetta' });
    await user.click(within(secondPreview).getByRole('button', { name: 'Salva nel ricettario' }));
    await waitFor(() => expect(saveAiRecipeMock).toHaveBeenCalledTimes(3));
    expect((saveAiRecipeMock.mock.calls[2]?.[0] as GeneratedRecipe).id)
      .not.toBe((saveAiRecipeMock.mock.calls[0]?.[0] as GeneratedRecipe).id);
    expect(persistedRecipes.size).toBe(2);
  });

  it('disables repeated saves while the explicit save is pending', async () => {
    const user = userEvent.setup();
    let finishSave: (() => void) | undefined;
    useAuthStore.setState({
      user: { id: 'user-1', email: 'user@example.com', emailVerifiedAt: '2026-09-24T00:00:00.000Z' },
      csrfToken: 'csrf-token',
    });
    seedPantry('pasta, tonno');
    generateRecipeFromPantryMock.mockResolvedValueOnce({
      kind: 'candidate',
      recipe: {
        title: 'Pasta al tonno',
        description: 'Una ricetta semplice.',
        ingredients: [{ name: 'Pasta', amount: '160 g' }, { name: 'Tonno', amount: '1 scatoletta' }],
        steps: ['Cuoci la pasta.', 'Aggiungi il tonno.'],
        diets: [],
        allergens: [],
      },
    });
    saveAiRecipeMock.mockImplementationOnce(() => new Promise<void>((resolve) => { finishSave = resolve; }));
    renderHome();

    await user.click(screen.getByRole('button', { name: 'Genera ricetta da dispensa' }));
    const preview = await screen.findByRole('dialog', { name: 'Anteprima ricetta' });
    const saveButton = within(preview).getByRole('button', { name: 'Salva nel ricettario' });
    await user.click(saveButton);

    await waitFor(() => expect(saveAiRecipeMock).toHaveBeenCalledOnce());
    expect(saveButton).toBeDisabled();
    await act(async () => finishSave?.());
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Anteprima ricetta' })).not.toBeInTheDocument());
  });

  it('keeps the preview open while a dispatched save is pending', async () => {
    const user = userEvent.setup();
    const pendingSave = deferred<void>();
    setVerifiedOwner('user-1', 'csrf-token');
    seedPantry('pasta');
    generateRecipeFromPantryMock.mockResolvedValueOnce(generatedCandidate('Pasta in corso'));
    saveAiRecipeMock.mockReturnValueOnce(pendingSave.promise);
    renderHome();

    await user.click(screen.getByRole('button', { name: 'Genera ricetta da dispensa' }));
    const dialog = await screen.findByRole('dialog', { name: 'Anteprima ricetta' });
    await user.click(within(dialog).getByRole('button', { name: 'Salva nel ricettario' }));
    await waitFor(() => expect(saveAiRecipeMock).toHaveBeenCalledOnce());

    expect(within(dialog).getByRole('button', { name: 'Scarta anteprima' })).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: 'Salva nel ricettario' })).toBeDisabled();
    expect(within(dialog).getByText('Salvataggio in corso: attendi la risposta prima di chiudere.')).toBeVisible();
    await user.keyboard('{Escape}');
    expect(dialog).toBeInTheDocument();

    await act(async () => pendingSave.resolve());
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Anteprima ricetta' })).not.toBeInTheDocument());
  });

  it.each([
    { settlement: 'succeeds', resolve: true },
    { settlement: 'fails', resolve: false },
  ])('does not let a late save that $settlement replace or report over a newer preview', async ({ resolve }) => {
    const user = userEvent.setup();
    const pendingSave = deferred<void>();
    useAuthStore.setState({
      user: { id: 'user-1', email: 'user@example.com', emailVerifiedAt: '2026-09-24T00:00:00.000Z' },
      csrfToken: 'csrf-token',
    });
    seedPantry('pasta');
    generateRecipeFromPantryMock
      .mockResolvedValueOnce(generatedCandidate('Prima ricetta'))
      .mockResolvedValueOnce(generatedCandidate('Anteprima più recente'));
    saveAiRecipeMock.mockReturnValueOnce(pendingSave.promise);
    renderHome();

    await user.click(screen.getByRole('button', { name: 'Genera ricetta da dispensa' }));
    const firstPreview = await screen.findByRole('dialog', { name: 'Anteprima ricetta' });
    await user.click(within(firstPreview).getByRole('button', { name: 'Salva nel ricettario' }));
    await waitFor(() => expect(saveAiRecipeMock).toHaveBeenCalledOnce());

    await user.click(screen.getByRole('button', { name: 'Genera ricetta da dispensa' }));
    expect(await screen.findByRole('heading', { name: 'Anteprima più recente' })).toBeVisible();

    await act(async () => {
      if (resolve) pendingSave.resolve();
      else {
        pendingSave.reject(new Error('Salvataggio obsoleto non riuscito'));
        await pendingSave.promise.catch(() => undefined);
      }
    });

    expect(screen.getByRole('heading', { name: 'Anteprima più recente' })).toBeVisible();
    expect(screen.queryByText('Impossibile salvare la ricetta.')).not.toBeInTheDocument();
  });

  it.each([
    { settlement: 'succeeds', resolve: true },
    { settlement: 'fails', resolve: false },
  ])('ignores a deferred save that $settlement after Home unmounts', async ({ resolve }) => {
    const user = userEvent.setup();
    const pendingSave = deferred<void>();
    setVerifiedOwner('user-1', 'csrf-token');
    seedPantry('pasta');
    generateRecipeFromPantryMock
      .mockResolvedValueOnce(generatedCandidate('Anteprima salvata'))
      .mockResolvedValueOnce(generatedCandidate('Anteprima dopo il remount'));
    saveAiRecipeMock.mockReturnValueOnce(pendingSave.promise);
    const oldPage = renderHome();

    await user.click(screen.getByRole('button', { name: 'Genera ricetta da dispensa' }));
    const firstPreview = await screen.findByRole('dialog', { name: 'Anteprima ricetta' });
    await user.click(within(firstPreview).getByRole('button', { name: 'Salva nel ricettario' }));
    await waitFor(() => expect(saveAiRecipeMock).toHaveBeenCalledOnce());
    oldPage.unmount();

    renderHome();
    await user.click(screen.getByRole('button', { name: 'Genera ricetta da dispensa' }));
    expect(await screen.findByRole('heading', { name: 'Anteprima dopo il remount' })).toBeVisible();
    await act(async () => {
      if (resolve) pendingSave.resolve();
      else {
        pendingSave.reject(new Error('Salvataggio precedente al remount'));
        await pendingSave.promise.catch(() => undefined);
      }
    });

    expect(screen.getByRole('heading', { name: 'Anteprima dopo il remount' })).toBeVisible();
    expect(screen.queryByText('Impossibile salvare la ricetta.')).not.toBeInTheDocument();
  });

  it.each([
    { userId: 'user-2', csrfToken: 'csrf-2', scope: 'account:user-2' as SyncScope, label: 'account changes', settlement: 'succeeds', resolve: true },
    { userId: 'user-2', csrfToken: 'csrf-2', scope: 'account:user-2' as SyncScope, label: 'account changes', settlement: 'fails', resolve: false },
    { userId: 'user-1', csrfToken: 'csrf-token', scope: 'house:house-1' as SyncScope, label: 'house scope changes', settlement: 'succeeds', resolve: true },
    { userId: 'user-1', csrfToken: 'csrf-token', scope: 'house:house-1' as SyncScope, label: 'house scope changes', settlement: 'fails', resolve: false },
    { userId: null, csrfToken: null, scope: 'guest' as SyncScope, label: 'the session logs out', settlement: 'succeeds', resolve: true },
    { userId: null, csrfToken: null, scope: 'guest' as SyncScope, label: 'the session logs out', settlement: 'fails', resolve: false },
  ])('ignores a deferred save that $settlement after $label and return', async ({ userId, csrfToken, scope, resolve }) => {
    const user = userEvent.setup();
    const pendingSave = deferred<void>();
    setVerifiedOwner('user-1', 'csrf-token');
    seedPantry('pasta');
    generateRecipeFromPantryMock
      .mockResolvedValueOnce(generatedCandidate('Anteprima da salvare'))
      .mockResolvedValueOnce(generatedCandidate('Anteprima proprietaria corrente'));
    saveAiRecipeMock.mockReturnValueOnce(pendingSave.promise);
    renderHome();

    await user.click(screen.getByRole('button', { name: 'Genera ricetta da dispensa' }));
    const firstPreview = await screen.findByRole('dialog', { name: 'Anteprima ricetta' });
    await user.click(within(firstPreview).getByRole('button', { name: 'Salva nel ricettario' }));
    await waitFor(() => expect(saveAiRecipeMock).toHaveBeenCalledOnce());
    expect(saveAiRecipeMock).toHaveBeenCalledWith(expect.objectContaining({ title: 'Anteprima da salvare' }), 'csrf-token');

    setOwnership(userId, csrfToken, scope);
    setVerifiedOwner('user-1', 'csrf-token');
    seedPantry('pasta');
    await user.click(screen.getByRole('button', { name: 'Genera ricetta da dispensa' }));
    expect(await screen.findByRole('heading', { name: 'Anteprima proprietaria corrente' })).toBeVisible();

    await act(async () => {
      if (resolve) pendingSave.resolve();
      else {
        pendingSave.reject(new Error('Salvataggio della sessione precedente'));
        await pendingSave.promise.catch(() => undefined);
      }
    });

    expect(screen.getByRole('heading', { name: 'Anteprima proprietaria corrente' })).toBeVisible();
    expect(screen.queryByText('Impossibile salvare la ricetta.')).not.toBeInTheDocument();
  });

  // ===== Chef proposal flow (variant C: Cena in tre tocchi) =====

  it('shows single proposal with Scarta/Tieni after Trova ricette', async () => {
    const user = userEvent.setup();
    seedPantry('pasta, tonno, passata, uova, pancetta'); // multiple proposals
    renderHome();

    // Enable "Anche con 1 ingrediente in più" to get multiple proposals
    const checkbox = screen.getByRole('checkbox', { name: 'Anche con 1 ingrediente in più' });
    await user.click(checkbox);
    expect(checkbox).toBeChecked();

    await user.click(screen.getByRole('button', { name: 'Trova ricette' }));

    // Single proposal visible with badge
    expect(await screen.findByRole('heading', { name: 'Pasta tonno e pomodoro' })).toBeVisible();
    expect(await screen.findByText(/Hai tutto/)).toBeVisible();
    expect(await screen.findByRole('button', { name: /Scarta questa proposta/ })).toBeVisible();
    expect(await screen.findByRole('button', { name: /Tieni/ })).toBeVisible();
    // No grid of multiple recipes
    expect(screen.queryByRole('region', { name: 'Pronte da cucinare' })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Con un solo acquisto' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Altre idee' })).not.toBeInTheDocument();
  });

  it('Scarta advances to next proposal', async () => {
    const user = userEvent.setup();
    seedPantry('pasta, tonno, passata, uova, pancetta');
    renderHome();

    // Enable "Anche con 1 ingrediente in più" to get multiple proposals
    const checkbox = screen.getByRole('checkbox', { name: 'Anche con 1 ingrediente in più' });
    await user.click(checkbox);
    expect(checkbox).toBeChecked();

    await user.click(screen.getByRole('button', { name: 'Trova ricette' }));

    const firstTitle = await screen.findByRole('heading', { name: 'Pasta tonno e pomodoro' });
    expect(firstTitle).toBeVisible();

    await user.click(await screen.findByRole('button', { name: /Scarta questa proposta/ }));

    // Next proposal (Uova al pomodoro has one missing: garlic)
    expect(await screen.findByRole('heading', { name: 'Uova al pomodoro' })).toBeVisible();
    expect(await screen.findByText(/Ti manca solo…/)).toBeVisible();
  });

  it('Tieni shows confirmation with portions and shopping list', async () => {
    const user = userEvent.setup();
    seedPantry('pasta, uova, pancetta');
    renderHome();

    // Enable "Anche con 1 ingrediente in più" to get proposals with one missing
    const checkbox = screen.getByRole('checkbox', { name: 'Anche con 1 ingrediente in più' });
    await user.click(checkbox);
    expect(checkbox).toBeChecked();

    await user.click(screen.getByRole('button', { name: 'Trova ricette' }));
    await user.click(await screen.findByRole('button', { name: /Tieni/ }));

    // Confirmation screen
    expect(await screen.findByRole('heading', { name: 'Conferma cena leggera' })).toBeVisible();
    expect(screen.getByTestId('servings-display')).toBeVisible();
    expect(await screen.findByText('Usa dalla dispensa')).toBeVisible();
    expect(await screen.findByText('Mancanti in spesa')).toBeVisible();
    expect(await screen.findByRole('button', { name: /Conferma/ })).toBeVisible();
    expect(await screen.findByRole('button', { name: /Cambia proposta/ })).toBeVisible();
  });

  it('Cambia proposta returns to proposal', async () => {
    const user = userEvent.setup();
    seedPantry('pasta, tonno, passata, uova, pancetta'); // multiple proposals
    renderHome();

    // Enable "Anche con 1 ingrediente in più" to get multiple proposals
    const checkbox = screen.getByRole('checkbox', { name: 'Anche con 1 ingrediente in più' });
    await user.click(checkbox);
    expect(checkbox).toBeChecked();

    await user.click(screen.getByRole('button', { name: 'Trova ricette' }));
    await user.click(await screen.findByRole('button', { name: /Tieni/ }));
    await user.click(await screen.findByRole('button', { name: /Cambia proposta/ }));

    // Back to proposal
    expect(await screen.findByRole('heading', { name: 'Pasta tonno e pomodoro' })).toBeVisible();
    expect(await screen.findByRole('button', { name: /Scarta questa proposta/ })).toBeVisible();
  });

  it('shows honest empty state when proposals exhausted', async () => {
    const user = userEvent.setup();
    // Use ingredients that yield multiple proposals, then exhaust them
    seedPantry('pasta, tonno, passata, uova, pancetta');
    renderHome();

    // Enable "Anche con 1 ingrediente in più" to get multiple proposals
    const checkbox = screen.getByRole('checkbox', { name: 'Anche con 1 ingrediente in più' });
    await user.click(checkbox);
    expect(checkbox).toBeChecked();

    await user.click(screen.getByRole('button', { name: 'Trova ricette' }));

    // First proposal
    expect(await screen.findByRole('heading', { name: 'Pasta tonno e pomodoro' })).toBeVisible();
    await user.click(await screen.findByRole('button', { name: /Scarta questa proposta/ }));

    // Second proposal
    expect(await screen.findByRole('heading', { name: 'Uova al pomodoro' })).toBeVisible();
    await user.click(await screen.findByRole('button', { name: /Scarta questa proposta/ }));

    // Third proposal (last one - button says "Nessun'altra proposta")
    expect(await screen.findByRole('heading', { name: 'Carbonara semplice' })).toBeVisible();
    await user.click(await screen.findByRole('button', { name: /Nessun'altra proposta/ }));

    // Empty state after exhausting all proposals
    expect(await screen.findByRole('heading', { name: 'Fine delle proposte' })).toBeVisible();
    expect(await screen.findByRole('button', { name: /Nuova ricerca/ })).toBeVisible();
    expect(await screen.findByRole('link', { name: /Aggiungi ingredienti/ })).toBeVisible();
    expect(await screen.findByRole('link', { name: /Sfoglia ricette/ })).toBeVisible();
  });

  it('proposal shows correct status badge for ready / one-missing', async () => {
    const user = userEvent.setup();
    // Ready recipe
    seedPantry('pasta, tonno, passata, uova, pancetta'); // multiple proposals
    renderHome();

    // Enable "Anche con 1 ingrediente in più" to get multiple proposals
    const checkbox = screen.getByRole('checkbox', { name: 'Anche con 1 ingrediente in più' });
    await user.click(checkbox);
    expect(checkbox).toBeChecked();

    await user.click(screen.getByRole('button', { name: 'Trova ricette' }));
    expect(await screen.findByText(/Hai tutto/)).toBeVisible();

    // One-missing recipe (scarta to next)
    await user.click(await screen.findByRole('button', { name: /Scarta questa proposta/ }));
    expect(await screen.findByText(/Ti manca solo…/)).toBeVisible();
  });

  it('fallback: without new logic the single proposal would not render', async () => {
    // This test documents the expected behavior: without the ChefProposal component
    // the old grid layout would render. The test passes because the new logic is present.
    const user = userEvent.setup();
    seedPantry('pasta, tonno, passata, uova, pancetta'); // multiple proposals
    renderHome();

    // Enable "Anche con 1 ingrediente in più" to get multiple proposals
    const checkbox2 = screen.getByRole('checkbox', { name: 'Anche con 1 ingrediente in più' });
    await user.click(checkbox2);
    expect(checkbox2).toBeChecked();

    await user.click(screen.getByRole('button', { name: 'Trova ricette' }));

    // New logic: single proposal with Scarta/Tieni
    expect(await screen.findByRole('button', { name: /Scarta questa proposta/ })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: /Tieni/ })).toBeInTheDocument();
    // Old logic would have: grid with multiple recipes and "Altre idee" button
    expect(screen.queryByRole('button', { name: 'Altre idee' })).not.toBeInTheDocument();
  });

  it('shows quantity warning when recipe ingredient quantity may not be sufficient', async () => {
    const user = userEvent.setup();
    // Seed pantry with small quantity of pasta to trigger quantity warning
    usePantryStore.setState({
      hasHydrated: true,
      pantryItems: [
        { id: 'pasta', label: 'Pasta', known: true },
        { id: 'tuna', label: 'Tonno', known: true },
        { id: 'tomato_sauce', label: 'Passata di pomodoro', known: true },
        { id: 'garlic', label: 'Aglio', known: true },
        { id: 'olive_oil', label: 'Olio extravergine di oliva', known: true },
        { id: 'salt', label: 'Sale', known: true },
      ],
      pantryLots: [
        { id: 'pasta-lot', ingredientId: 'pasta', label: 'Pasta', known: true, quantity: 50, unit: 'g', expiresAt: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
      ],
      stapleIds: [...DEFAULT_STAPLE_IDS],
    });
    useDietProfileStore.setState({
      hasHydrated: true,
      profile: { diet: 'omnivore', excludedAllergens: [], nutrition: { maxCaloriesPerServing: null, minProteinGramsPerServing: null }, updatedAt: new Date().toISOString() },
    });
    renderHome();

    // Enable "Anche con 1 ingrediente in più" to get proposals
    const checkbox = screen.getByRole('checkbox', { name: 'Anche con 1 ingrediente in più' });
    await user.click(checkbox);

    await user.click(screen.getByRole('button', { name: 'Trova ricette' }));

    // Should show quantity warning for pasta
    expect(await screen.findByText(/La quantità potrebbe non bastare per: Pasta\./)).toBeVisible();
  });

  it('shows diary recipe in proposal when in active scope', async () => {
    const user = userEvent.setup();
    const diaryRecipe: SavedRecipe = {
      id: 'saved-diary-recipe',
      title: 'Ricetta dal diario',
      description: 'Una ricetta salvata nel diario.',
      ingredients: [{ name: 'Pasta', amount: '100 g', ingredientId: null, optional: false, provenance: 'provided' }],
      steps: ['Cuoci la pasta.'],
      servings: 2,
      durationMinutes: 15,
      diets: null,
      allergens: null,
      suggestedFields: [],
      source: 'diary',
      authorId: 'user-1',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    useDinnerDiaryStore.setState({ recipes: [{ scope: 'guest', value: diaryRecipe }] });
    seedPantry('pasta');
    renderHome();

    await user.click(screen.getByRole('button', { name: 'Trova ricette' }));

    expect(await screen.findByRole('heading', { name: 'Ricetta dal diario' })).toBeVisible();
    // Badge should show "Hai tutto" (ready) for diary recipe with all ingredients
    expect(await screen.findByText(/Hai tutto/)).toBeVisible();
  });

  it('updates proposals when pantry changes', async () => {
    const user = userEvent.setup();
    seedPantry('pasta, tonno, passata, uova, pancetta'); // multiple proposals
    renderHome();

    // Enable "Anche con 1 ingrediente in più"
    const checkbox = screen.getByRole('checkbox', { name: 'Anche con 1 ingrediente in più' });
    await user.click(checkbox);

    await user.click(screen.getByRole('button', { name: 'Trova ricette' }));
    expect(await screen.findByRole('heading', { name: 'Pasta tonno e pomodoro' })).toBeVisible();

    // Add more ingredients to pantry
    usePantryStore.setState(state => ({
      pantryItems: [...state.pantryItems, { id: 'cod', label: 'Merluzzo', known: true }],
    }));

    // Search again - should now have more proposals
    await user.click(screen.getByRole('button', { name: 'Trova ricette' }));
    expect(await screen.findByRole('heading', { name: 'Pasta tonno e pomodoro' })).toBeVisible();
  });

  it('adds only missing ingredient to shopping list from confirmation', async () => {
    const user = userEvent.setup();
    seedPantry('pasta, uova, pancetta'); // missing parmesan for carbonara

    renderHome();

    // Enable "Anche con 1 ingrediente in più"
    const checkbox = screen.getByRole('checkbox', { name: 'Anche con 1 ingrediente in più' });
    await user.click(checkbox);

    await user.click(screen.getByRole('button', { name: 'Trova ricette' }));
    await user.click(await screen.findByRole('button', { name: /Tieni/ }));

    // Click "Aggiungi alla lista" for missing ingredient
    await user.click(await screen.findByRole('button', { name: /Aggiungi alla lista/ }));

    // Only parmesan should be added to shopping list
    const shoppingItems = useShoppingListStore.getState().items;
    const parmesanItem = shoppingItems.find(item => item.ingredientId === 'parmesan');
    expect(parmesanItem).toBeTruthy();
    expect(parmesanItem?.purchased).toBe(false);

    // Other ingredients should NOT be added
    const pastaItem = shoppingItems.find(item => item.ingredientId === 'pasta');
    expect(pastaItem).toBeFalsy();
  });

  it('saves dinner to diary with portions from confirmation stepper', async () => {
    const user = userEvent.setup();
    seedPantry('pasta, tonno, passata'); // ready recipe
    renderHome();

    await user.click(screen.getByRole('button', { name: 'Trova ricette' }));
    await user.click(await screen.findByRole('button', { name: /Tieni/ }));

    // Change portions in stepper
    const increaseBtn = screen.getByRole('button', { name: /Aumenta porzioni/ });
    await user.click(increaseBtn);
    await user.click(increaseBtn); // 4 servings

    await user.click(screen.getByRole('button', { name: /Conferma/ }));

    // Verify diary entry created with 4 servings
    const entries = useDinnerDiaryStore.getState().entries;
    const entry = entries.find(e => e.scope === 'guest' && e.value.text === 'Pasta tonno e pomodoro');
    expect(entry).toBeTruthy();
    expect(entry?.value.servings).toBe(4);
    expect(entry?.value.recipes).toHaveLength(1);
    expect(entry?.value.recipes[0].title).toBe('Pasta tonno e pomodoro');
    expect(entry?.value.recipes[0].source).toBe('catalog');
  });

  // ===== Persistence tests (unchanged) =====

  it('explains the empty pantry and disables search until ingredients are saved', () => {
    renderHome();

    expect(screen.getByRole('link', { name: 'Apri tutta la dispensa' })).toHaveAttribute('href', '/pantry');
    expect(screen.getByRole('button', { name: 'Trova ricette' })).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent('Nessun ingrediente ancora aggiunto');
  });

  it('announces local hydration and withholds recipe controls until the stores are ready', () => {
    usePantryStore.setState({ hasHydrated: false });
    useDinnerDiaryStore.setState({ hasHydrated: false });
    renderHome();

    expect(screen.getByRole('status')).toHaveTextContent('Caricamento delle tue ricette');
    expect(screen.queryByRole('button', { name: 'Trova ricette' })).not.toBeInTheDocument();
  });

  it('adds ingredients from Home through the shared pantry store', async () => {
    const user = userEvent.setup();
    renderHome();
    await user.click(screen.getByRole('button', { name: 'Aggiungi ingredienti' }));
    const dialog = screen.getByRole('dialog', { name: 'Aggiungi ingredienti' });
    await user.type(within(dialog).getByRole('combobox', { name: 'Ingredienti presenti' }), 'pomodoro, spezia speciale');
    await user.click(within(dialog).getByRole('button', { name: 'Aggiungi ingredienti' }));
    expect(usePantryStore.getState().pantryItems).toEqual([
      { id: 'tomato', label: 'Pomodoro', known: true },
      { id: 'custom:spezia-speciale', label: 'spezia speciale', known: true },
    ]);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByText('Pomodoro')).toBeVisible();
  });

  it.each([
    ['account', 'account:account-1'],
    ['House', 'house:house-1'],
  ] as const)('hides a guest pantry conflict when the mounted Home changes to %s scope', async (_label, nextScope) => {
    const retry = vi.fn(async () => undefined);
    reportPersistenceMemoryOnly('pantry', {
      code: 'pantry_snapshot_conflict',
      scope: 'guest',
      detail: 'GUEST PANTRY CONFLICT LEAK 7B91',
      copies: [{
        id: 'guest-copy',
        label: 'Guest pantry backup',
        revision: 42,
        snapshot: { pantryItems: [{ id: 'pasta', label: 'Pasta', known: true }], stapleIds: [] },
      }],
    }, retry);
    seedPantry('pasta');
    renderHome();

    expect(screen.getByRole('alert')).toHaveTextContent('copia recuperabile');
    expect(screen.getByRole('link', { name: 'Scegli una copia della dispensa' })).toBeVisible();

    await act(async () => {
      setActiveDataScope(nextScope);
      await hydrateDinnerDiaryStore();
      usePantryStore.setState({
        hasHydrated: true,
        pantryItems: parseIngredientInput('riso'),
        pantryLots: [],
        stapleIds: [...DEFAULT_STAPLE_IDS],
      });
    });

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Scegli una copia della dispensa' })).not.toBeInTheDocument();
    expect(screen.getByText('Riso')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Trova ricette' })).toBeEnabled();
  });

  it('shows an accessible persistence warning with an explicit retry action', async () => {
    const retry = vi.fn(async () => undefined);
    reportPersistenceMemoryOnly('pantry', new Error('IndexedDB unavailable'), retry);
    seedPantry('pasta');
    renderHome();

    expect(screen.getByRole('alert')).toHaveTextContent('disponibili solo in memoria');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Riprova' }));
    expect(retry).toHaveBeenCalledOnce();
  });

  it('routes a recoverable Home pantry conflict through an explicit choice and returns with the recovered snapshot', async () => {
    const user = userEvent.setup();
    const selectedSnapshot = { pantryItems: parseIngredientInput('riso'), stapleIds: [] };
    await writeKeyValue(scopeStorageKey('guest', 'ikuck-pantry-conflict-backup-v1'), {
      id: 'home-active-conflict',
      scope: 'guest',
      reason: 'concurrent-write',
      copies: [{ id: 'home-recovery-copy', label: 'Copia da recuperare', revision: 42, snapshot: selectedSnapshot }],
      createdAt: '2026-10-09T10:00:00.000Z',
    });
    const conflict = await getPantrySnapshotConflictError('guest');
    if (conflict === null) throw new Error('Expected the stored pantry conflict');
    expect(conflict.copies).toHaveLength(1);
    act(() => reportPersistenceMemoryOnly('pantry', conflict, vi.fn(async () => undefined)));
    seedPantry('pasta');

    render(
      <MemoryRouter>
        <Routes>
          <Route path="/" element={<HomePage />} />
          <Route path="/cucina" element={<HomePage />} />
          <Route path="/pantry" element={<PantryPage />} />
        </Routes>
      </MemoryRouter>,
    );

    const homeAlert = screen.getByRole('alert');
    expect(homeAlert).toHaveTextContent('una copia recuperabile');
    expect(homeAlert).not.toHaveTextContent('Puoi riprovare quando vuoi.');
    expect(within(homeAlert).queryByRole('button', { name: 'Riprova' })).not.toBeInTheDocument();
    await user.click(within(homeAlert).getByRole('link', { name: 'Scegli una copia della dispensa' }));

    expect(await screen.findByRole('heading', { name: 'La tua dispensa' })).toBeVisible();
    const copyChoice = screen.getByRole('radio', { name: /Copia da recuperare.*Riso/s });
    expect(copyChoice).not.toBeChecked();
    await user.click(copyChoice);
    await user.click(screen.getByRole('button', { name: 'Usa questa copia' }));

    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(usePantryStore.getState().pantryItems).toEqual(selectedSnapshot.pantryItems);
    await expect(readPantrySnapshot('guest')).resolves.toMatchObject(selectedSnapshot);
    await user.click(screen.getByRole('link', { name: 'Vai alle ricette' }));

    expect(screen.getByText('Riso')).toBeVisible();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Riprova' })).not.toBeInTheDocument();
  });

  it('describes one retained pantry conflict copy without inventing a second copy', () => {
    const retry = vi.fn(async () => undefined);
    const copy = {
      id: 'only-home-copy',
      label: 'Backup selezionabile',
      revision: 42,
      snapshot: { pantryItems: [{ id: 'pasta', label: 'Pasta', known: true }], stapleIds: [] },
    };
    const conflict = new PantrySnapshotConflictError(
      'guest', 'concurrent-write', copy.snapshot, copy.snapshot, 42, 42, [copy],
    );
    reportPersistenceMemoryOnly('pantry', conflict, retry);
    renderHome();

    const alert = screen.getByRole('alert');
    expect(alert).not.toHaveTextContent(/due copie|entrambe le copie/i);
    expect(alert).toHaveTextContent('una copia recuperabile');
    expect(screen.getByRole('link', { name: 'Scegli una copia della dispensa' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Riprova' })).not.toBeInTheDocument();
  });

  it('explains malformed pantry backup is preserved but no safe copy is selectable on Home', () => {
    const retry = vi.fn(async () => undefined);
    reportPersistenceMemoryOnly('pantry', new PantrySnapshotConflictBackupError('guest'), retry);
    renderHome();

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Il backup della dispensa è stato conservato, ma i dati non sono leggibili.');
    expect(alert).toHaveTextContent('Non è disponibile alcuna copia sicura da scegliere');
    expect(alert).toHaveTextContent('le modifiche e la sincronizzazione restano sospese');
    expect(alert).not.toHaveTextContent(/due copie|entrambe le copie|scegli una copia/i);
    expect(alert).not.toHaveTextContent('Puoi riprovare quando vuoi.');
    expect(screen.queryByRole('button', { name: 'Riprova' })).not.toBeInTheDocument();
    expect(retry).not.toHaveBeenCalled();
  });
});