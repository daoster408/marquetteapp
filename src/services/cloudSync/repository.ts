import { AppSettings, CloudUser, CloudWorkspaceData, CoupleMember, Cycle, MigrationSnapshot } from '../../types';
import type { PendingEdit } from './edits';
import type { FreshStartReview } from './migration';

// A failed local identity check must lock the chart, even during an offline retry.
export class SessionReadError extends Error {}

export interface AuthCredentials {
  email: string;
  password: string;
  displayName?: string;
}

export interface GoogleCredentials {
  idToken?: string | null;
  accessToken?: string | null;
}

export interface CloudRepository {
  isConfigured(): boolean;
  isGoogleSignInConfigured(): boolean;
  subscribeToAuth(
    onChange: (user: CloudUser | null) => void,
    onError?: (error: Error) => void,
    onRestoring?: (uid: string) => void,
    cachedUid?: string,
  ): () => void;
  signInWithEmail(credentials: AuthCredentials): Promise<void>;
  signUpWithEmail(credentials: AuthCredentials): Promise<void>;
  signInWithGoogle(credentials: GoogleCredentials): Promise<void>;
  signOut(): Promise<void>;
  getUserProfile(uid: string): Promise<CloudUser | null>;
  subscribeToWorkspace(coupleId: string, onChange: (data: CloudWorkspaceData) => void, onError: (error: Error) => void): () => void;
  createWorkspace(owner: CloudUser, settings: AppSettings): Promise<string>;
  uploadMigration(coupleId: string, user: CloudUser, snapshot: MigrationSnapshot, reviewed?: Cycle[]): Promise<void>;
  replaceTestCycle(review: FreshStartReview): Promise<boolean>;
  commitEdit(change: PendingEdit): Promise<void>;
  createInviteCode(coupleId: string, owner: CloudUser): Promise<string>;
  joinWorkspaceWithInvite(user: CloudUser, inviteCode: string): Promise<string>;
  removeMember(coupleId: string, owner: CloudUser, memberUid: string): Promise<void>;
  deleteWorkspace(coupleId: string, owner: CloudUser): Promise<void>;
}

export function getActiveMember(members: CoupleMember[], uid: string | undefined): CoupleMember | null {
  if (!uid) return null;
  return members.find(member => member.uid === uid && !member.removedAt) || null;
}

export function isOwner(members: CoupleMember[], uid: string | undefined): boolean {
  return getActiveMember(members, uid)?.role === 'owner';
}
