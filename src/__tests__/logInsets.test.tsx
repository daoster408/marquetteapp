import React, { act } from 'react';
import { ScrollView, StyleSheet } from 'react-native';
import { Button } from 'react-native-paper';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import LogScreen from '../screens/LogScreen';
import { getTodayISO } from '../utils/marquetteAlgorithm';

const renderer = require('react-test-renderer');
const mockCurrentCycle = jest.fn();
jest.mock('../store', () => ({ useCycleStore: () => ({ getCurrentCycle: mockCurrentCycle }) }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: jest.fn() }));
jest.mock('react-native-paper', () => ({
  Card: Object.assign(({ children }: React.PropsWithChildren) => children, { Title: 'Title', Content: 'Content' }),
  Button: 'Button', Text: 'Text', TextInput: 'Input', Snackbar: 'Snackbar',
  List: { Item: 'Item' }, SegmentedButtons: 'SegmentedButtons',
}));

it.each([
  ['Save Log', 48], ['Update Log', 48], ['Save Log', 24], ['Update Log', 0],
] as const)('keeps %s inside the scroll viewport with a %i dp bottom inset', (label, bottom) => {
  const date = getTodayISO();
  mockCurrentCycle.mockReturnValue({ id: 'local', startDate: date, days: label === 'Save Log' ? [] : [{ date }] });
  jest.mocked(useSafeAreaInsets).mockReturnValue({ top: 24, left: 0, right: 0, bottom });
  let screen: ReturnType<typeof renderer.create>;
  act(() => { screen = renderer.create(<LogScreen navigation={{}} />); });
  try {
    const scroll = screen.root.findByType(ScrollView);
    expect(scroll.findAllByType(Button)).toContainEqual(expect.objectContaining({
      props: expect.objectContaining({ children: label }),
    }));
    expect(StyleSheet.flatten(scroll.props.style).marginBottom).toBe(bottom);
  } finally {
    act(() => screen.unmount());
  }
});
