// src/firebase.ts
import { initializeApp } from "firebase/app";
import { getFirestore } from "firebase/firestore";
import { getAuth, GoogleAuthProvider } from "firebase/auth"; 

// For Firebase JS SDK v7.20.0 and later, measurementId is optional
const firebaseConfig = {
  apiKey: "AIzaSyBg6_uhZ_PjP_nwSdZJhxJBZ2aw4btNb2o",
  authDomain: "vawc-alert.firebaseapp.com",
  projectId: "vawc-alert",
  storageBucket: "vawc-alert.firebasestorage.app",
  messagingSenderId: "378138520138",
  appId: "1:378138520138:web:06a97ca66d4ab1ec7f54b3",
  measurementId: "G-YFH02P4CJF"
};

const app = initializeApp(firebaseConfig);
console.log("🔥 Firebase project from web app:", app.options.projectId);
export const db = getFirestore(app);

// NEW: auth for admin panel
export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();

// optional, but fine to keep
export default app;