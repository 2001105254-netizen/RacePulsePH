/**
 * Dynamically loads Firebase Storage and the initialized storage bucket on demand
 * so read-only Participation and Socials views do not download `vendor-firebase-storage`.
 */
export async function loadFirebaseStorage() {
  const [storageSdk, { storage }] = await Promise.all([
    import('firebase/storage'),
    import('../firebaseStorage'),
  ]);
  return { ...storageSdk, storage };
}
