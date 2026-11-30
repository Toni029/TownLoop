import type { TextStyle } from 'react-native';

type TitleWeight = 'bold' | 'extra';

export function titleTypography(dark = false, weight: TitleWeight = 'extra'): TextStyle {
  return {
    fontFamily: weight === 'bold' ? 'NunitoBold' : 'NunitoExtraBold',
    fontWeight: 'normal',
    color: dark ? '#f1f5f9' : '#000000',
  };
}
