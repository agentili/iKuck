import { useCallback, useMemo, useState } from 'react';
import type { RecipeSuggestion } from '../domain/types';

interface UseChefProposalsOptions {
  suggestions: RecipeSuggestion[];
  onConfirm: (suggestion: RecipeSuggestion) => void;
}

interface UseChefProposalsReturn {
  currentProposal: RecipeSuggestion | null;
  currentIndex: number;
  isLastProposal: boolean;
  showConfirmation: boolean;
  showEmptyState: boolean;
  goToNext: () => void;
  goToConfirmation: () => void;
  confirm: () => void;
  backToProposal: () => void;
  newSearch: () => void;
  reset: () => void;
}

export function useChefProposals({
  suggestions,
  onConfirm,
}: UseChefProposalsOptions): UseChefProposalsReturn {
  const [currentIndex, setCurrentIndex] = useState(0);
  const [showConfirmation, setShowConfirmation] = useState(false);
  const [showEmptyState, setShowEmptyState] = useState(false);

  const currentProposal = useMemo(() => {
    if (showEmptyState || suggestions.length === 0) return null;
    return suggestions[currentIndex] ?? null;
  }, [suggestions, currentIndex, showEmptyState]);

  const isLastProposal = currentIndex >= suggestions.length - 1;

  const goToNext = useCallback(() => {
    if (currentIndex < suggestions.length - 1) {
      setCurrentIndex((i) => i + 1);
    } else {
      setShowEmptyState(true);
    }
  }, [currentIndex, suggestions.length]);

  const goToConfirmation = useCallback(() => {
    setShowConfirmation(true);
  }, []);

  const confirm = useCallback(() => {
    if (currentProposal) {
      onConfirm(currentProposal);
    }
    setShowConfirmation(false);
    setCurrentIndex(0);
    setShowEmptyState(false);
  }, [currentProposal, onConfirm]);

  const backToProposal = useCallback(() => {
    setShowConfirmation(false);
  }, []);

  const newSearch = useCallback(() => {
    setShowEmptyState(false);
    setCurrentIndex(0);
    setShowConfirmation(false);
  }, []);

  const reset = useCallback(() => {
    setCurrentIndex(0);
    setShowConfirmation(false);
    setShowEmptyState(false);
  }, []);

  return {
    currentProposal,
    currentIndex,
    isLastProposal,
    showConfirmation,
    showEmptyState,
    goToNext,
    goToConfirmation,
    confirm,
    backToProposal,
    newSearch,
    reset,
  };
}