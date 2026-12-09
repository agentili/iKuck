/**
 * Catalog recipes whose artwork ships with the frontend under `frontend/public/recipe-images/`.
 * The image API never queues paid generation for these ids.
 */
export const BUNDLED_RECIPE_IMAGE_IDS: readonly string[] = [
  'pollo-al-limone',
  'straccetti-manzo-rucola',
  'polpette-al-pomodoro',
  'tacchino-peperoni',
  'pasta-tonno-pomodoro',
  'merluzzo-olive-pomodorini',
  'salmone-al-limone',
  'insalata-ceci-tonno',
  'frittata-zucchine',
  'uova-al-pomodoro',
  'omelette-spinaci',
  'carbonara-semplice',
  'pasta-e-ceci',
  'lenticchie-in-umido',
  'insalata-fagioli-cipolla',
  'burger-di-ceci',
  'pasta-alla-norma',
  'couscous-verdure',
  'zuppa-rustica-verdure',
  'riso-zucchine-piselli',
];

const bundled = new Set(BUNDLED_RECIPE_IMAGE_IDS);

export const hasBundledRecipeImage = (recipeId: string): boolean => bundled.has(recipeId);
