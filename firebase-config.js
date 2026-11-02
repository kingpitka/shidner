// Firebase settings for Shidner.
// Paste the values from Firebase console → Project settings → General → Your apps → Web app (</> icon).
// These values are not secret: Firebase web config is meant to be public. Access is controlled by
// firestore.rules, which you paste into Firebase console → Firestore Database → Rules.
export const firebaseConfig = {
  apiKey: 'AIzaSyDyfnUtdw0Yze8mDhSMoty_4z1SqdZVhhE',
  authDomain: 'shidner-214a4.firebaseapp.com',
  projectId: 'shidner-214a4',
  storageBucket: 'shidner-214a4.firebasestorage.app',
  messagingSenderId: '151617515390',
  appId: '1:151617515390:web:004bcf45339d382b520d2f',
};

// The account with this username is the admin. If you change it, change it in firestore.rules too.
export const ADMIN_USERNAME = 'matthew';

// Usernames are stored in Firebase as <username>@<this domain>. No email is ever sent.
// example.com is reserved for exactly this kind of use, so nobody can own these addresses.
export const USER_EMAIL_DOMAIN = 'shidner.example.com';
