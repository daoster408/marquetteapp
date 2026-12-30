import React from 'react';
import Constants from 'expo-constants';
import * as Updates from 'expo-updates';
import { Text } from 'react-native-paper';
import { COLORS } from '../constants';

export function DogfoodVersion() {
  if (Constants.expoConfig?.extra?.appVariant !== 'dogfood') return null;
  const source = Updates.isEmbeddedLaunch ? 'bundled' : Updates.updateId?.slice(-8) || 'development';
  return (
    <Text variant="bodySmall" style={{ color: COLORS.textSecondary, textAlign: 'center', marginVertical: 8 }}>
      Dogfood {Constants.expoConfig.version} / {source}
    </Text>
  );
}
