import type { CoatId, CoatStyle } from './types.js';

export const DEFAULT_COAT: CoatId = 'black';

export const COATS: Record<CoatId, CoatStyle> = {
  black: {
    id: 'black',
    label: 'Black',
    swatch: '#050505',
    accent: '#E9B53A',
    fur: '#050505',
    rim: '#424242',
    eye: '#E9B53A',
    lid: '#050505',
    pupil: null,
    spinnerColors: [
      [246, 246, 243],
      [233, 181, 58],
    ],
    pattern: 'solid',
    mouth: '#A32A38',
    tongue: '#EA6F7F',
  },
  orange: {
    id: 'orange',
    label: 'Orange Tabby',
    swatch: '#EE8E35',
    accent: '#C55F14',
    fur: '#EE8E35',
    rim: '#B4520F',
    eye: '#FFF3D6',
    lid: '#4A1F06',
    pupil: '#1D0D04',
    spinnerColors: [
      [255, 243, 214],
      [197, 95, 20],
    ],
    pattern: 'tabby',
    stripeColor: '#C55F14',
    mouth: '#A32A38',
    tongue: '#F27D8A',
  },
  tuxedo: {
    id: 'tuxedo',
    label: 'Tuxedo',
    swatch: '#111116',
    accent: '#F6F5F0',
    fur: '#111116',
    rim: '#464652',
    eye: '#E4C144',
    lid: '#111116',
    pupil: '#16161C',
    spinnerColors: [
      [246, 245, 240],
      [228, 193, 68],
    ],
    pattern: 'tuxedo',
    bibColor: '#F6F5F0',
    mouth: '#A32A38',
    tongue: '#EC7383',
  },
  calico: {
    id: 'calico',
    label: 'Calico',
    swatch: '#F7F2E8',
    accent: '#E88332',
    fur: '#F7F2E8',
    rim: '#C5BBA8',
    eye: '#D98A28',
    lid: '#3A2E28',
    pupil: '#1E1815',
    spinnerColors: [
      [42, 36, 34],
      [232, 131, 50],
    ],
    pattern: 'calico',
    patchColor: '#E88332',
    secondaryPatchColor: '#2A2422',
    mouth: '#B4404E',
    tongue: '#F18492',
  },
  siamese: {
    id: 'siamese',
    label: 'Siamese',
    swatch: '#EEE4D3',
    accent: '#443226',
    fur: '#EEE4D3',
    rim: '#B9A991',
    eye: '#4DA6E8',
    lid: '#2C2018',
    pupil: '#161214',
    spinnerColors: [
      [238, 228, 211],
      [77, 166, 232],
    ],
    pattern: 'siamese',
    pointColor: '#443226',
    mouth: '#9A3844',
    tongue: '#EB7B89',
  },
  white: {
    id: 'white',
    label: 'Odd-Eye White',
    swatch: '#FAFAFA',
    accent: '#4DA6E8',
    fur: '#FAFAFA',
    rim: '#C8C8CC',
    eye: '#4DA6E8',
    eyeSecondary: '#E9B53A',
    lid: '#505058',
    pupil: '#1C1C22',
    spinnerColors: [
      [77, 166, 232],
      [233, 181, 58],
    ],
    pattern: 'solid',
    mouth: '#D67B8A',
    tongue: '#F6A4B0',
  },
};

export const COAT_LIST: readonly CoatStyle[] = [
  COATS.black,
  COATS.orange,
  COATS.tuxedo,
  COATS.calico,
  COATS.siamese,
  COATS.white,
];

export function getCoatStyle(id?: CoatId | string): CoatStyle {
  if (id && id in COATS) {
    return COATS[id as CoatId];
  }
  return COATS[DEFAULT_COAT];
}
