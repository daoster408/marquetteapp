import React from 'react';
import { Alert, ScrollView, StyleSheet, View } from 'react-native';
import { Button, Divider, Text } from 'react-native-paper';
import { COLORS } from '../constants';
import type { ChartEdit } from '../services/cloudSync/edits';
import { useCycleStore } from '../store';
import { exportSavedEdits } from '../utils/backupData';

function describe(edit: ChartEdit) {
  switch (edit.kind) {
    case 'day': {
      const { day } = edit;
      if (edit.field === 'intercourse') {
        return [day.date, day.intercourse ? 'Intercourse marked' : 'Intercourse unmarked'];
      }
      return [day.date, [
        'Reading: ' + day.reading,
        day.bleeding && 'Bleeding: ' + day.bleeding,
        day.isMonitorReset && 'Monitor reset',
        day.isAutoPeak && 'Automatic peak',
        day.notes && 'Notes: ' + day.notes,
      ].filter(Boolean).join('\n')];
    }
    case 'add':
      return [edit.cycle.isComplete ? 'Add past cycle' : 'Start cycle', [
        edit.cycle.startDate, edit.cycle.endDate && 'through ' + edit.cycle.endDate,
        edit.cycle.peakDay && 'Peak day: ' + edit.cycle.peakDay,
      ].filter(Boolean).join(' ')];
    case 'delete':
      return ['Remove past cycle', edit.startDate || 'Start date unavailable'];
    case 'settings':
      return ['Chart settings', [
        edit.values.intention,
        edit.values.conservativeMode !== undefined && (edit.values.conservativeMode ? 'Conservative mode on' : 'Conservative mode off'),
      ].filter(Boolean).join('\n')];
  }
}

export default function RecoveryScreen() {
  const { getRecoveryEdits, dismissRecovery } = useCycleStore();
  const items = getRecoveryEdits();
  if (!items.length) {
    return <Text style={styles.content}>No saved edits available to review.</Text>;
  }
  const dismiss = () => {
    Alert.alert('Remove these saved copies?',
      'This cannot be undone. The family chart will not change.', [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Remove copies', style: 'destructive', onPress: () => dismissRecovery(items.map(item => item.id)) },
      ]);
  };
  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text variant="titleMedium">These edits did not sync</Text>
      <Text>The family chart changed. These copies are saved only on this phone. Go back to compare and re-enter any changes you still need.</Text>
      {items.map(({ id, edit }) => {
        const [title, detail] = describe(edit);
        return (
          <View key={id}>
            <Divider style={styles.divider} />
            <Text variant="titleSmall">{title}</Text>
            <Text selectable>{detail}</Text>
          </View>
        );
      })}
      <Divider />
      <Text>The export contains private information. Keep it somewhere safe. It is for reference only, not a chart backup.</Text>
      <Button mode="outlined" icon="export-variant" onPress={() => exportSavedEdits(items.map(item => item.edit))}>
        Export saved edits
      </Button>
      <Button icon="delete-outline" textColor={COLORS.error} onPress={dismiss}>Remove saved copies</Button>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 20, gap: 16, paddingBottom: 48 },
  divider: { marginBottom: 12 },
});
