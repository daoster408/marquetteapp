import React, { useState } from 'react';
import { Alert, ScrollView, StyleSheet, View } from 'react-native';
import { Button, Card, HelperText, Text } from 'react-native-paper';
import { useCycleStore } from '../store';
import { COLORS } from '../constants';
import { reviewExtension } from '../services/cloudSync/migration';

function FreshStartScreen() {
  const { freshStartReview, freshStartBusy, cancelFreshStart, confirmFreshStart } = useCycleStore();
  if (!freshStartReview) return null;
  const { backup, previous } = freshStartReview;
  const entries = backup.cycles.reduce((total, cycle) => total + cycle.days.length, 0);
  const replace = async () => {
    try {
      const verified = await confirmFreshStart();
      if (verified === null) return;
      if (verified) Alert.alert('Import verified', 'The saved family chart matches the backup history.');
      else Alert.alert('Imported, not verified', 'The upload finished, but the saved history could not be confirmed. Reconnect and check the chart before editing.');
    } catch (error) {
      Alert.alert('Import not confirmed', error instanceof Error && !('code' in error)
        ? error.message : 'Reconnect and check the family chart before trying again.');
    }
  };

  return (
    <ScrollView contentContainerStyle={styles.review}>
      <Text variant="headlineSmall" style={styles.title}>Replace the test cycle?</Text>
      <Text variant="bodyMedium" style={styles.subtitle}>
        Current chart: one cycle starting {previous.startDate}, with {previous.days.length} daily entries.
      </Text>
      <Text variant="bodyMedium" style={styles.subtitle}>
        Backup: {backup.cycles.length} cycles and {entries} daily entries. Your family and settings will stay the same.
      </Text>
      <Text variant="bodyMedium" style={styles.warning}>
        This permanently replaces the current cycle on all synced devices. Keep a separate backup and pause edits on other phones.
      </Text>
      <Button mode="outlined" disabled={freshStartBusy} onPress={cancelFreshStart} style={styles.button}>
        Cancel
      </Button>
      <Button mode="contained" buttonColor={COLORS.error} icon="backup-restore"
        loading={freshStartBusy} disabled={freshStartBusy} onPress={replace} style={styles.button}>
        Replace Test Cycle
      </Button>
    </ScrollView>
  );
}

export default function MigrationScreen({ freshStart = false }: { freshStart?: boolean }) {
  return freshStart ? <FreshStartScreen /> : <ImportScreen />;
}

function ImportScreen() {
  const {
    cloudError,
    cycles,
    dismissLocalMigration,
    getPendingMigration,
    extensionOwnerUid,
    isCurrentUserOwner,
    uploadLocalDataToCloud,
  } = useCycleStore();
  const [isSubmitting, setIsSubmitting] = useState(false);
  const pendingLocalMigration = getPendingMigration();
  if (!pendingLocalMigration) return null;
  const hasCloudCycles = cycles.length > 0;
  const localCycleCount = pendingLocalMigration.cycles.length;
  let plan: ReturnType<typeof reviewExtension> | undefined;
  if (extensionOwnerUid && hasCloudCycles && isCurrentUserOwner()) {
    try {
      plan = reviewExtension(pendingLocalMigration.cycles, cycles);
    } catch {
      // A realtime update may have made a previously staged backup incompatible.
    }
  }
  const blocked = extensionOwnerUid ? !plan?.writes.length : hasCloudCycles;

  const upload = async () => {
    setIsSubmitting(true);
    try {
      await uploadLocalDataToCloud();
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <View style={styles.container}>
      <Card style={styles.card}>
        <Card.Content>
          <Text variant="headlineSmall" style={styles.title}>Review Import</Text>
          <Text variant="bodyMedium" style={styles.subtitle}>
            {plan ? `New cycles: ${plan.addedCycles}. New daily entries: ${plan.addedDays}.${plan.closesCycle ? ' The current cycle will be marked complete.' : ''} Family settings will stay the same.`
              : `Cycles in backup: ${localCycleCount}. Nothing has been uploaded yet.`}
          </Text>

          {blocked ? (
            <Text variant="bodyMedium" style={styles.warning}>
              {extensionOwnerUid ? 'No compatible additions are available. Your family chart is unchanged.' : 'This chart already has data. The owner can review a JSON backup in Settings.'}
            </Text>
          ) : (
            <Button
              mode="contained"
              icon="cloud-upload-outline"
              onPress={upload}
              loading={isSubmitting}
              disabled={isSubmitting}
              style={styles.button}
            >
              {plan ? 'Add Missing History' : 'Upload Local Data'}
            </Button>
          )}

          <Button mode="outlined" onPress={dismissLocalMigration} disabled={isSubmitting} style={styles.button}>
            Keep Cloud Family Chart
          </Button>

          {!!cloudError && (
            <HelperText type="error" visible>
              {cloudError}
            </HelperText>
          )}
        </Card.Content>
      </Card>
    </View>
  );
}

const styles = StyleSheet.create({
  review: {
    flexGrow: 1,
    justifyContent: 'center',
    padding: 24,
    backgroundColor: COLORS.background,
  },
  container: {
    flex: 1,
    justifyContent: 'center',
    padding: 20,
    backgroundColor: COLORS.background,
  },
  card: {
    borderRadius: 12,
  },
  title: {
    color: COLORS.primary,
    textAlign: 'center',
    marginBottom: 8,
  },
  subtitle: {
    color: COLORS.textSecondary,
    textAlign: 'center',
    marginBottom: 16,
  },
  warning: {
    color: COLORS.warning,
    marginBottom: 12,
    textAlign: 'center',
  },
  button: {
    marginTop: 10,
  },
});
