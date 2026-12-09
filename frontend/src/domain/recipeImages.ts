export interface RecipeImageAsset {
  src: string;
  width: number;
  height: number;
  alt: string;
  /** Every bundled image is illustrative: it shows the dish, not a photo of this exact recipe. */
  illustrative: true;
  origin: 'ai-generated';
  generatedOn: string;
}

/** Shared art direction, kept with the assets so the set can be regenerated consistently. */
export const RECIPE_IMAGE_STYLE = 'Realistic editorial food photograph, 4:3 landscape, three-quarter overhead angle, one home-cooked portion in a matte off-white ceramic dish on a warm light oak table, soft natural window light from the left, no people, hands, text or logos.';

const GENERATED_ON = '2026-12-08';

const asset = (id: string, description: string): RecipeImageAsset => ({
  src: `/recipe-images/${id}.webp`,
  width: 960,
  height: 720,
  alt: `${description}; immagine generata con AI, illustrativa e non una foto della ricetta.`,
  illustrative: true,
  origin: 'ai-generated',
  generatedOn: GENERATED_ON,
});

/** Bundled, precached artwork for every catalog recipe. Generated once and reviewed before release. */
export const RECIPE_IMAGES: Readonly<Record<string, RecipeImageAsset>> = {
  'pollo-al-limone': asset('pollo-al-limone', 'Bocconcini di pollo dorati con fettine di limone e prezzemolo in un piatto chiaro'),
  'straccetti-manzo-rucola': asset('straccetti-manzo-rucola', 'Straccetti di manzo rosolati su un letto di rucola con uno spicchio di limone'),
  'polpette-al-pomodoro': asset('polpette-al-pomodoro', 'Polpette di carne nella passata di pomodoro con parmigiano e basilico'),
  'tacchino-peperoni': asset('tacchino-peperoni', 'Straccetti di tacchino con peperoni rossi, gialli e verdi e cipolla'),
  'pasta-tonno-pomodoro': asset('pasta-tonno-pomodoro', 'Spaghetti al pomodoro con tonno sbriciolato e prezzemolo'),
  'merluzzo-olive-pomodorini': asset('merluzzo-olive-pomodorini', 'Filetto di merluzzo con pomodorini, olive nere e prezzemolo'),
  'salmone-al-limone': asset('salmone-al-limone', 'Filetto di salmone dorato con fettine di limone e prezzemolo'),
  'insalata-ceci-tonno': asset('insalata-ceci-tonno', 'Insalata di ceci, tonno, pomodoro e cipolla rossa in una ciotola'),
  'frittata-zucchine': asset('frittata-zucchine', 'Frittata alta di zucchine con una fetta tagliata'),
  'uova-al-pomodoro': asset('uova-al-pomodoro', 'Due uova cotte nel sugo di pomodoro con basilico in un tegamino'),
  'omelette-spinaci': asset('omelette-spinaci', 'Omelette ripiegata con spinaci e parmigiano accanto a foglie di spinaci freschi'),
  'carbonara-semplice': asset('carbonara-semplice', 'Spaghetti alla carbonara con pancetta croccante e pepe nero'),
  'pasta-e-ceci': asset('pasta-e-ceci', 'Pasta e ceci cremosa in una fondina con un filo d’olio e rosmarino'),
  'lenticchie-in-umido': asset('lenticchie-in-umido', 'Lenticchie in umido con carota e sedano in una ciotola, accanto a una fetta di pane'),
  'insalata-fagioli-cipolla': asset('insalata-fagioli-cipolla', 'Insalata di fagioli cannellini con cipolla rossa, pomodoro e prezzemolo'),
  'burger-di-ceci': asset('burger-di-ceci', 'Due burger di ceci dorati con insalata e uno spicchio di limone'),
  'pasta-alla-norma': asset('pasta-alla-norma', 'Rigatoni al pomodoro con melanzane fritte, basilico e formaggio grattugiato'),
  'couscous-verdure': asset('couscous-verdure', 'Cous cous con zucchine, peperoni e piselli in una ciotola'),
  'zuppa-rustica-verdure': asset('zuppa-rustica-verdure', 'Zuppa di verdure a pezzi con patate e carote, accanto a una fetta di pane tostato'),
  'riso-zucchine-piselli': asset('riso-zucchine-piselli', 'Riso cremoso con zucchine, piselli e parmigiano'),
};
