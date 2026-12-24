import { doc, getDoc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import { db } from '../../firebase.ts';
import {
  buildUserProfileUpdateFields,
  normalizeUserProfileFields,
  type UserProfileInput,
} from '../../domain/userProfile.ts';

/**
 * Automatically creates or updates `/users/{uid}` in Firestore whenever a verified
 * user signs in or switches/joins a pharmacy. Firestore provisions the `users`
 * collection automatically on the first write.
 */
export async function syncUserProfileRemote(
  input: UserProfileInput
): Promise<{ created: boolean } | null> {
  const normalized = normalizeUserProfileFields(input);
  if (!normalized) return null;

  const userRef = doc(db, 'users', normalized.uid);
  const existingSnap = await getDoc(userRef);

  if (!existingSnap.exists()) {
    await setDoc(userRef, {
      ...normalized,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      lastLoginAt: serverTimestamp(),
    });
    return { created: true };
  }

  await updateDoc(userRef, {
    ...buildUserProfileUpdateFields(normalized),
    updatedAt: serverTimestamp(),
    lastLoginAt: serverTimestamp(),
  });
  return { created: false };
}
