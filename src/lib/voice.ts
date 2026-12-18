import { formatArrivalDate } from './domain.ts';
import type { RealNearbyPharmacy, VoiceLang } from '../types/matrix.ts';

export interface VoiceLanguageOption {
  code: VoiceLang;
  nativeLabel: string;
  englishLabel: string;
}

export const VOICE_LANG_OPTIONS: VoiceLanguageOption[] = [
  { code: 'en-IN', nativeLabel: 'English', englishLabel: 'English' },
  { code: 'te-IN', nativeLabel: 'తెలుగు', englishLabel: 'Telugu' },
  { code: 'kn-IN', nativeLabel: 'ಕನ್ನಡ', englishLabel: 'Kannada' },
  { code: 'hi-IN', nativeLabel: 'हिन्दी', englishLabel: 'Hindi' },
];

export interface LocalizedSimpleCopy {
  myLocation: string;
  tapSpeak: string;
  listening: string;
  yes: string;
  no: string;
  available: string;
  notAvailable: string;
  arrivingLabel: string;
  callToConfirm: string;
  call: string;
  directions: string;
  listen: string;
  seeMoreMaps: string;
  searchPlaceholder: string;
  scanQr: string;
  largeText: string;
  easyMode: string;
  myOrders: string;
  myMedicines: string;
  cart: string;
  reportSuspicious: string;
}

export const SIMPLE_COPY: Record<VoiceLang, LocalizedSimpleCopy> = {
  'en-IN': {
    myLocation: 'Use My Location',
    tapSpeak: 'Speak Medicine',
    listening: 'Listening... Speak now',
    yes: 'Yes',
    no: 'No',
    available: 'Available',
    notAvailable: 'Not available',
    arrivingLabel: 'Arriving on',
    callToConfirm: 'Call to confirm',
    call: 'Call',
    directions: 'Go / Map',
    listen: 'Listen',
    seeMoreMaps: 'See more in Google Maps',
    searchPlaceholder: 'Search medicine (Dolo 650, Paracetamol, Batch)...',
    scanQr: 'Scan QR',
    largeText: 'Large Text',
    easyMode: 'Easy Icon Mode',
    myOrders: 'Orders & Reservations',
    myMedicines: 'My Medicines',
    cart: 'Cart',
    reportSuspicious: 'Report Suspicious',
  },
  'te-IN': {
    myLocation: 'నా లొకేషన్',
    tapSpeak: 'మందు పేరు చెప్పండి',
    listening: 'వింటున్నాను... మాట్లాడండి',
    yes: 'అవును',
    no: 'కాదు',
    available: 'లభ్యం',
    notAvailable: 'లేదు',
    arrivingLabel: 'వచ్చే తేదీ:',
    callToConfirm: 'ఫోన్ చేసి కనుక్కోండి',
    call: 'కాల్ చేయండి',
    directions: 'దారి చూపు',
    listen: 'వినండి',
    seeMoreMaps: 'Google Maps లో మరిన్ని చూడండి',
    searchPlaceholder: 'మందు పేరు టైప్ చేయండి...',
    scanQr: 'QR స్కాన్',
    largeText: 'పెద్ద అక్షరాలు',
    easyMode: 'సులభ ఐకాన్ మోడ్',
    myOrders: 'ఆర్డర్లు & రిజర్వేషన్లు',
    myMedicines: 'నా మందులు',
    cart: 'కార్ట్',
    reportSuspicious: 'అనుమానాస్పద ఫిర్యాదు',
  },
  'kn-IN': {
    myLocation: 'ನನ್ನ ಸ್ಥಳ',
    tapSpeak: 'ಔಷಧಿ ಹೆಸರು ಹೇಳಿ',
    listening: 'ಕೇಳುತ್ತಿದ್ದೇನೆ... ಮಾತನಾಡಿ',
    yes: 'ಹೌದು',
    no: 'ಇಲ್ಲ',
    available: 'ಲಭ್ಯವಿದೆ',
    notAvailable: 'ಲಭ್ಯವಿಲ್ಲ',
    arrivingLabel: 'ಬರುವ ದಿನಾಂಕ:',
    callToConfirm: 'ಫೋನ್ ಮಾಡಿ ಕೇಳಿ',
    call: 'ಕರೆ ಮಾಡಿ',
    directions: 'ದಾರಿ ನೋಡಿ',
    listen: 'ಕೇಳಿ',
    seeMoreMaps: 'Google Maps ನಲ್ಲಿ ಇನ್ನಷ್ಟು ನೋಡಿ',
    searchPlaceholder: 'ಔಷಧಿ ಹೆಸರು ಬರೆಯಿರಿ...',
    scanQr: 'QR ಸ್ಕ್ಯಾನ್',
    largeText: 'ದೊಡ್ಡ ಅಕ್ಷರ',
    easyMode: 'ಸುಲಭ ಐಕಾನ್ ಮೋಡ್',
    myOrders: 'ಆರ್ಡರ್‌ಗಳು & ಬುಕಿಂಗ್',
    myMedicines: 'ನನ್ನ ಔಷಧಿಗಳು',
    cart: 'ಕಾರ್ಟ್',
    reportSuspicious: 'ಅನುಮಾನಾಸ್ಪದ ವರದಿ',
  },
  'hi-IN': {
    myLocation: 'मेरा स्थान',
    tapSpeak: 'दवाई का नाम बोलें',
    listening: 'सुन रहा हूँ... बोलिए',
    yes: 'हाँ',
    no: 'नहीं',
    available: 'उपलब्ध है',
    notAvailable: 'उपलब्ध नहीं',
    arrivingLabel: 'आने की तारीख:',
    callToConfirm: 'फोन करके पूछें',
    call: 'कॉल करें',
    directions: 'रास्ता देखें',
    listen: 'सुनें',
    seeMoreMaps: 'Google Maps में और देखें',
    searchPlaceholder: 'दवाई का नाम लिखें...',
    scanQr: 'QR स्कैन',
    largeText: 'बड़े अक्षर',
    easyMode: 'आसान आइकन मोड',
    myOrders: 'ऑर्डर और बुकिंग',
    myMedicines: 'मेरी दवाइयाँ',
    cart: 'कार्ट',
    reportSuspicious: 'संदिग्ध रिपोर्ट',
  },
};

export function stopSpeaking() {
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    window.speechSynthesis.cancel();
  }
}

export function speakText(text: string, lang: VoiceLang): boolean {
  if (typeof window === 'undefined' || !('speechSynthesis' in window) || !text.trim()) {
    return false;
  }
  try {
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = lang;
    utterance.rate = 0.94;
    const voices = window.speechSynthesis.getVoices();
    const baseLang = lang.split('-')[0].toLowerCase();
    const matched =
      voices.find((v) => v.lang.toLowerCase() === lang.toLowerCase()) ||
      voices.find((v) => v.lang.toLowerCase().startsWith(baseLang));
    if (matched) {
      utterance.voice = matched;
    }
    window.speechSynthesis.speak(utterance);
    return true;
  } catch {
    return false;
  }
}

export function buildSinglePharmacySpeech(
  pharmacy: RealNearbyPharmacy,
  medicineName: string,
  lang: VoiceLang,
): string {
  const med = medicineName.trim() || 'medicine';
  const dist = `${pharmacy.distanceKm} km`;
  const arrival = pharmacy.liveStatus?.arrivingDate
    ? formatArrivalDate(pharmacy.liveStatus.arrivingDate)
    : '';

  if (lang === 'te-IN') {
    if (pharmacy.stockStatus === 'Available') {
      return `${pharmacy.name}, ${dist} దూరంలో ఉంది. ${med} ఇక్కడ లభ్యంగా ఉంది.`;
    }
    if (pharmacy.stockStatus === 'Arriving' && arrival) {
      return `${pharmacy.name}, ${dist} దూరంలో ఉంది. ${med} ${arrival} న వస్తుంది.`;
    }
    if (pharmacy.stockStatus === 'Not available') {
      return `${pharmacy.name}, ${dist} దూరంలో ఉంది. ${med} ప్రస్తుతం లేదు.`;
    }
    return `${pharmacy.name}, ${dist} దూరంలో ఉంది. ${med} కోసం ఫోన్ చేసి కనుక్కోండి.`;
  }

  if (lang === 'kn-IN') {
    if (pharmacy.stockStatus === 'Available') {
      return `${pharmacy.name}, ${dist} ದೂರದಲ್ಲಿದೆ. ${med} ಇಲ್ಲಿ ಲಭ್ಯವಿದೆ.`;
    }
    if (pharmacy.stockStatus === 'Arriving' && arrival) {
      return `${pharmacy.name}, ${dist} ದೂರದಲ್ಲಿದೆ. ${med} ${arrival} ರಂದು ಬರುತ್ತದೆ.`;
    }
    if (pharmacy.stockStatus === 'Not available') {
      return `${pharmacy.name}, ${dist} ದೂರದಲ್ಲಿದೆ. ${med} ಸದ್ಯಕ್ಕೆ ಲಭ್ಯವಿಲ್ಲ.`;
    }
    return `${pharmacy.name}, ${dist} ದೂರದಲ್ಲಿದೆ. ${med} ಗಾಗಿ ಫೋನ್ ಮಾಡಿ ಕೇಳಿ.`;
  }

  if (lang === 'hi-IN') {
    if (pharmacy.stockStatus === 'Available') {
      return `${pharmacy.name}, ${dist} दूर है। ${med} यहाँ उपलब्ध है।`;
    }
    if (pharmacy.stockStatus === 'Arriving' && arrival) {
      return `${pharmacy.name}, ${dist} दूर है। ${med} ${arrival} को आएगी।`;
    }
    if (pharmacy.stockStatus === 'Not available') {
      return `${pharmacy.name}, ${dist} दूर है। ${med} अभी उपलब्ध नहीं है।`;
    }
    return `${pharmacy.name}, ${dist} दूर है। ${med} के लिए फोन करके पूछें।`;
  }

  if (pharmacy.stockStatus === 'Available') {
    return `${pharmacy.name}, ${dist} away. ${med} is available.`;
  }
  if (pharmacy.stockStatus === 'Arriving' && arrival) {
    return `${pharmacy.name}, ${dist} away. ${med} is arriving on ${arrival}.`;
  }
  if (pharmacy.stockStatus === 'Not available') {
    return `${pharmacy.name}, ${dist} away. ${med} is not available.`;
  }
  return `${pharmacy.name}, ${dist} away. Call to confirm ${med}.`;
}

export function buildResultSpokenSummary(
  pharmacies: RealNearbyPharmacy[],
  medicineName: string,
  townName: string,
  lang: VoiceLang,
): string {
  const med = medicineName.trim() || 'medicine';
  if (pharmacies.length === 0) {
    if (lang === 'te-IN') return `${townName} దగ్గర మెడికల్ షాపులు దొరకలేదు. Google Maps లో చూడండి.`;
    if (lang === 'kn-IN') return `${townName} ಹತ್ತಿರ ಮೆಡಿಕಲ್ ಸ್ಟೋರ್ ಕಂಡುಬಂದಿಲ್ಲ. Google Maps ನಲ್ಲಿ ನೋಡಿ.`;
    if (lang === 'hi-IN') return `${townName} के पास कोई मेडिकल स्टोर नहीं मिला। Google Maps में देखें।`;
    return `No pharmacies found near ${townName}. Try See more in Google Maps.`;
  }

  const availableShops = pharmacies.filter((p) => p.stockStatus === 'Available');
  const arrivingShops = pharmacies.filter((p) => p.stockStatus === 'Arriving');
  const top = availableShops[0] ?? arrivingShops[0] ?? pharmacies[0];
  const single = buildSinglePharmacySpeech(top, med, lang);

  if (lang === 'te-IN') {
    return `${townName} దగ్గర ${pharmacies.length} మెడికల్ షాపులు దొరికాయి. ${single}`;
  }
  if (lang === 'kn-IN') {
    return `${townName} ಹತ್ತಿರ ${pharmacies.length} ಮೆಡಿಕಲ್ ಸ್ಟೋರ್‌ಗಳು ಸಿಕ್ಕಿವೆ. ${single}`;
  }
  if (lang === 'hi-IN') {
    return `${townName} के पास ${pharmacies.length} मेडिकल स्टोर मिले हैं। ${single}`;
  }
  return `Found ${pharmacies.length} pharmacies near ${townName}. ${single}`;
}
