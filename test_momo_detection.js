// Test script for MoMo network detection
// Run with: node test_momo_detection.js

function detectMomoNetwork(phone) {
    let normalized = String(phone || '').replace(/\D/g, '');
    
    // Normalize to 0-prefix format for detection
    if (normalized.startsWith('233')) {
        normalized = '0' + normalized.substring(3);
    } else if (!normalized.startsWith('0')) {
        normalized = '0' + normalized;
    }
    
    if (/^0(24|54|55|59|25|53)/.test(normalized)) return 'mtn';
    if (/^0(20|50)/.test(normalized)) return 'tgo';
    if (/^0(26|56|27|57)/.test(normalized)) return 'att';
    return null;
}

function normalizePhoneTo233(phone) {
    const digits = String(phone || '').replace(/\D/g, '');
    if (digits.startsWith('233')) return digits;
    if (digits.startsWith('0')) return '233' + digits.substring(1);
    return '233' + digits;
}

// Test cases
const testNumbers = [
    // MTN
    { input: '0244123456', expectedNetwork: 'mtn', expected233: '233244123456' },
    { input: '0541234567', expectedNetwork: 'mtn', expected233: '233541234567' },
    { input: '0551234567', expectedNetwork: 'mtn', expected233: '233551234567' },
    { input: '0591234567', expectedNetwork: 'mtn', expected233: '233591234567' },
    { input: '0251234567', expectedNetwork: 'mtn', expected233: '233251234567' },
    { input: '0531234567', expectedNetwork: 'mtn', expected233: '233531234567' },
    
    // Telecel
    { input: '0201234567', expectedNetwork: 'tgo', expected233: '233201234567' },
    { input: '0501234567', expectedNetwork: 'tgo', expected233: '233501234567' },
    
    // AirtelTigo
    { input: '0261234567', expectedNetwork: 'att', expected233: '233261234567' },
    { input: '0561234567', expectedNetwork: 'att', expected233: '233561234567' },
    { input: '0271234567', expectedNetwork: 'att', expected233: '233271234567' },
    { input: '0571234567', expectedNetwork: 'att', expected233: '233571234567' },
    
    // Already 233 format
    { input: '233244123456', expectedNetwork: 'mtn', expected233: '233244123456' },
    { input: '233201234567', expectedNetwork: 'tgo', expected233: '233201234567' },
    
    // Without leading 0
    { input: '244123456', expectedNetwork: 'mtn', expected233: '233244123456' },
    { input: '201234567', expectedNetwork: 'tgo', expected233: '233201234567' },
    
    // With spaces and dashes
    { input: '024-412-3456', expectedNetwork: 'mtn', expected233: '233244123456' },
    { input: '020 123 4567', expectedNetwork: 'tgo', expected233: '233201234567' },
    
    // Unknown network
    { input: '0301234567', expectedNetwork: null, expected233: '233301234567' },
    { input: '0991234567', expectedNetwork: null, expected233: '233991234567' },
];

console.log('Testing MoMo Network Detection\n');
console.log('='.repeat(80));

let passed = 0;
let failed = 0;

testNumbers.forEach((test, index) => {
    const detectedNetwork = detectMomoNetwork(test.input);
    const normalized233 = normalizePhoneTo233(test.input);
    
    const networkMatch = detectedNetwork === test.expectedNetwork;
    const normalizeMatch = normalized233 === test.expected233;
    
    if (networkMatch && normalizeMatch) {
        passed++;
        console.log(`✅ Test ${index + 1}: ${test.input}`);
        console.log(`   Network: ${detectedNetwork || 'null'} | 233 Format: ${normalized233}`);
    } else {
        failed++;
        console.log(`❌ Test ${index + 1}: ${test.input}`);
        if (!networkMatch) {
            console.log(`   Network FAILED: Expected ${test.expectedNetwork}, got ${detectedNetwork}`);
        }
        if (!normalizeMatch) {
            console.log(`   Normalize FAILED: Expected ${test.expected233}, got ${normalized233}`);
        }
    }
    console.log('');
});

console.log('='.repeat(80));
console.log(`\nResults: ${passed} passed, ${failed} failed out of ${testNumbers.length} tests`);

if (failed === 0) {
    console.log('\n🎉 All tests passed!');
    process.exit(0);
} else {
    console.log('\n⚠️  Some tests failed!');
    process.exit(1);
}
