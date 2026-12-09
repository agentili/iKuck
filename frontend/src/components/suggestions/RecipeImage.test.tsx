import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RecipeImageMetadata } from '@ikuck/shared/contracts';
import RecipeImage from './RecipeImage';

const remoteImage = vi.hoisted(() => ({ current: { metadata: undefined as RecipeImageMetadata | undefined, url: undefined as string | undefined } }));
vi.mock('../../ai/recipeImages', () => ({ useRecipeImage: () => remoteImage.current }));

afterEach(() => { remoteImage.current = { metadata: undefined, url: undefined }; });

describe('RecipeImage', () => {
  it('labels bundled AI artwork and preserves fixed image dimensions', () => {
    render(<RecipeImage recipeId="uova-al-pomodoro" recipeTitle="Uova al pomodoro" variant="detail" />);
    const image = screen.getByRole('img', { name: /immagine generata con AI, illustrativa/i });
    expect(image).toHaveAttribute('src', '/recipe-images/uova-al-pomodoro.webp');
    expect(image).toHaveAttribute('width', '960');
    expect(image).toHaveAttribute('height', '720');
    expect(screen.getByText('Immagine generata con AI · illustrativa, non una foto della ricetta')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Genera immagine' })).not.toBeInTheDocument();
  });

  it('keeps the card caption short', () => {
    render(<RecipeImage recipeId="pollo-al-limone" recipeTitle="Pollo al limone" />);
    expect(screen.getByText('Immagine generata con AI')).toBeInTheDocument();
  });

  it('shows a labeled illustration when a recipe has no image or the bundled file fails', () => {
    const { rerender } = render(<RecipeImage recipeId="nonexistent-recipe" recipeTitle="Ricetta personale" />);
    expect(screen.getByRole('img', { name: 'Illustrazione per Ricetta personale' })).toBeInTheDocument();
    expect(screen.getByText('Illustrazione della ricetta')).toBeInTheDocument();
    rerender(<RecipeImage recipeId="uova-al-pomodoro" recipeTitle="Uova al pomodoro" />);
    fireEvent.error(screen.getByRole('img', { name: /immagine generata con AI/i }));
    expect(screen.getByRole('img', { name: 'Illustrazione per Uova al pomodoro' })).toBeInTheDocument();
  });

  it('credits remote Commons and Pexels images for private recipes', () => {
    remoteImage.current = { url: 'blob:commons', metadata: { state: 'ready', metadataVersion: 2, url: '/v1/recipe-images/assets/a', width: 720, height: 720, source: 'wikimedia', author: 'Test photographer', sourceUrl: 'https://commons.wikimedia.org/wiki/File:Test.jpg', license: 'https://creativecommons.org/publicdomain/zero/1.0/' } };
    const { rerender } = render(<RecipeImage recipeId="private-recipe" recipeTitle="Ricetta privata" variant="detail" />);
    expect(screen.getByRole('img', { name: 'Ricetta privata: immagine illustrativa' })).toHaveAttribute('src', 'blob:commons');
    expect(screen.getByRole('link', { name: 'Wikimedia Commons' })).toHaveAttribute('href', 'https://commons.wikimedia.org/wiki/File:Test.jpg');
    expect(screen.getByRole('link', { name: 'CC0 1.0' })).toHaveAttribute('href', 'https://creativecommons.org/publicdomain/zero/1.0/');
    remoteImage.current = { url: 'blob:pexels', metadata: { state: 'ready', url: '/v1/recipe-images/assets/b', width: 720, height: 720, source: 'pexels', author: 'Legacy credit', sourceUrl: 'https://www.pexels.com/photo/test-1/', license: 'https://www.pexels.com/license/' } };
    rerender(<RecipeImage recipeId="private-recipe" recipeTitle="Ricetta privata" variant="detail" />);
    expect(screen.getByRole('link', { name: 'Pexels' })).toHaveAttribute('href', 'https://www.pexels.com/photo/test-1/');
    expect(screen.getByText(/Foto illustrativa · Legacy credit/)).toBeInTheDocument();
  });
});
