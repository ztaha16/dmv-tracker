import { initializeApp } from "firebase/app";
import { getFirestore, collection, doc, getDocs, setDoc, deleteDoc } from "firebase/firestore";
import { getAuth, GoogleAuthProvider, signInWithPopup, signOut, onAuthStateChanged } from "firebase/auth";
import { firebaseConfig } from "./firebase.js";

const app = initializeApp(firebaseConfig);
const db = getFirestore(app);
export const auth = getAuth(app);
export { onAuthStateChanged };

export const signIn = () => signInWithPopup(auth, new GoogleAuthProvider()).catch(e => alert("Sign-in failed: " + e.message));
export const signOutUser = () => signOut(auth);

function explain(e) {
  console.error(e);
  alert(e.code === "permission-denied" ? "Not saved. Sign in with your own Google account to make changes." : "Not saved: " + e.message);
  throw e;
}

export async function loadAll(name) {
  const snap = await getDocs(collection(db, name));
  return snap.docs.map(d => ({ ...d.data(), id: d.id }));
}
// JSON round trip drops "undefined" values, which Firestore rejects
export const saveDoc = (name, id, data) => setDoc(doc(db, name, id), JSON.parse(JSON.stringify(data))).catch(explain);
export const removeDoc = (name, id) => deleteDoc(doc(db, name, id)).catch(explain);
export async function clearCollection(name) {
  const snap = await getDocs(collection(db, name));
  await Promise.all(snap.docs.map(d => deleteDoc(d.ref))).catch(explain);
}
