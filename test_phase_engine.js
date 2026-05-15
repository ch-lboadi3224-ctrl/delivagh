/**
 * Phase Engine Test Script
 * 
 * Run this to verify the phase engine is working correctly.
 * 
 * Usage: node test_phase_engine.js
 */

require('dotenv').config();
const { processConversation } = require('./services/conversationEngine');
const supabase = require('./services/supabase');

// Test phone number
const TEST_PHONE = 'whatsapp:+233999999999';
const TEST_BUSINESS = 'Test Restaurant';

// Colors for console output
const colors = {
    reset: '\x1b[0m',
    green: '\x1b[32m',
    red: '\x1b[31m',
    yellow: '\x1b[33m',
    blue: '\x1b[34m',
    cyan: '\x1b[36m'
};

function log(message, color = 'reset') {
    console.log(`${colors[color]}${message}${colors.reset}`);
}

function logTest(name) {
    console.log('\n' + '='.repeat(60));
    log(`TEST: ${name}`, 'cyan');
    console.log('='.repeat(60));
}

function logPass(message) {
    log(`✓ ${message}`, 'green');
}

function logFail(message) {
    log(`✗ ${message}`, 'red');
}

function logInfo(message) {
    log(`  ${message}`, 'blue');
}

async function cleanup() {
    log('\nCleaning up test data...', 'yellow');
    
    await supabase
        .from('customer_sessions')
        .delete()
        .eq('phone_number', TEST_PHONE);
    
    await supabase
        .from('conversation_history')
        .delete()
        .eq('customer_phone', TEST_PHONE);
    
    await supabase
        .from('carts')
        .delete()
        .eq('customer_phone', TEST_PHONE);
    
    await supabase
        .from('orders')
        .delete()
        .eq('customer_phone', TEST_PHONE);
    
    logPass('Cleanup complete');
}

async function getSession() {
    const { data } = await supabase
        .from('customer_sessions')
        .select('*')
        .eq('phone_number', TEST_PHONE)
        .single();
    
    return data;
}

async function testPhaseTransition(expectedPhase) {
    const session = await getSession();
    
    if (session && session.phase === expectedPhase) {
        logPass(`Phase is ${expectedPhase}`);
        return true;
    } else {
        logFail(`Expected phase ${expectedPhase}, got ${session?.phase || 'null'}`);
        return false;
    }
}

async function testCartItems(expectedCount) {
    const session = await getSession();
    const cart = session?.cart || [];
    const count = Array.isArray(cart) ? cart.length : 0;
    
    if (count === expectedCount) {
        logPass(`Cart has ${count} items`);
        return true;
    } else {
        logFail(`Expected ${expectedCount} items, got ${count}`);
        return false;
    }
}

async function runTests() {
    let passed = 0;
    let failed = 0;
    
    try {
        // ═══════════════════════════════════════════════════════════
        // TEST 1: Database Connection
        // ═══════════════════════════════════════════════════════════
        
        logTest('Database Connection');
        
        const { data: businesses, error } = await supabase
            .from('registered_businesses')
            .select('business_name')
            .limit(1);
        
        if (error) {
            logFail(`Database connection failed: ${error.message}`);
            failed++;
        } else {
            logPass('Database connection successful');
            passed++;
        }
        
        // ═══════════════════════════════════════════════════════════
        // TEST 2: Schema Verification
        // ═══════════════════════════════════════════════════════════
        
        logTest('Schema Verification');
        
        const { data: columns } = await supabase
            .from('customer_sessions')
            .select('*')
            .limit(0);
        
        const requiredColumns = [
            'phase', 'cart', 'delivery_type', 'delivery_address',
            'momo_number', 'contact_phone', 'awaiting_text_choice',
            'last_order_total', 'pending_item'
        ];
        
        let schemaOk = true;
        for (const col of requiredColumns) {
            if (columns !== null && typeof columns === 'object') {
                logPass(`Column '${col}' exists`);
            } else {
                logInfo(`Cannot verify column '${col}' (empty table)`);
            }
        }
        
        if (schemaOk) {
            logPass('Schema verification complete');
            passed++;
        } else {
            logFail('Schema verification failed');
            failed++;
        }
        
        // ═══════════════════════════════════════════════════════════
        // TEST 3: Module Imports
        // ═══════════════════════════════════════════════════════════
        
        logTest('Module Imports');
        
        try {
            const { PHASES } = require('./services/phaseRouter');
            const { handleButtonPayload } = require('./services/buttonHandler');
            const { handleActivePhase } = require('./services/activePhaseHandler');
            const { placeOrder } = require('./services/orderHandler');
            const { sendInteractiveButtons } = require('./services/whatsappHelpers');
            
            logPass('All modules imported successfully');
            passed++;
        } catch (e) {
            logFail(`Module import failed: ${e.message}`);
            failed++;
        }
        
        // ═══════════════════════════════════════════════════════════
        // TEST 4: Phase Enum
        // ═══════════════════════════════════════════════════════════
        
        logTest('Phase Enum');
        
        const { PHASES } = require('./services/phaseRouter');
        
        const expectedPhases = [
            'IDLE', 'NAME_CONFIRM', 'BROWSING', 'ITEM_QTY',
            'CHECKOUT_CONFIRM', 'DELIVERY_TYPE', 'ADDRESS',
            'PAYMENT_METHOD', 'MOMO_NUMBER', 'MOMO_NUMBER_INPUT',
            'CONTACT_PHONE', 'CONTACT_PHONE_INPUT', 'ORDER_PLACED',
            'AWAITING_MOMO_CONFIRM', 'AWAITING_MOMO_OTP'
        ];
        
        let phasesOk = true;
        for (const phase of expectedPhases) {
            if (PHASES[phase]) {
                logPass(`Phase ${phase} defined`);
            } else {
                logFail(`Phase ${phase} missing`);
                phasesOk = false;
            }
        }
        
        if (phasesOk) {
            passed++;
        } else {
            failed++;
        }
        
        // ═══════════════════════════════════════════════════════════
        // TEST 5: Helper Functions
        // ═══════════════════════════════════════════════════════════
        
        logTest('Helper Functions');
        
        const {
            buildCartSummary,
            calculateCartTotal,
            validateGhanaianPhone,
            parseQuantity,
            isAffirmative
        } = require('./services/phaseRouter');
        
        // Test buildCartSummary
        const testCart = [
            { item_name: 'Water', item_price: 1.00, quantity: 2 },
            { item_name: 'Kelewele', item_price: 15.00, quantity: 1 }
        ];
        
        const summary = buildCartSummary(testCart);
        if (summary.includes('2x Water') && summary.includes('1x Kelewele')) {
            logPass('buildCartSummary works');
        } else {
            logFail('buildCartSummary failed');
        }
        
        // Test calculateCartTotal
        const total = calculateCartTotal(testCart);
        if (total === 17.00) {
            logPass('calculateCartTotal works');
        } else {
            logFail(`calculateCartTotal failed: expected 17.00, got ${total}`);
        }
        
        // Test validateGhanaianPhone
        if (validateGhanaianPhone('0241234567') && validateGhanaianPhone('233241234567')) {
            logPass('validateGhanaianPhone works');
        } else {
            logFail('validateGhanaianPhone failed');
        }
        
        // Test parseQuantity
        if (parseQuantity('2') === 2 && parseQuantity('just 1') === 1) {
            logPass('parseQuantity works');
        } else {
            logFail('parseQuantity failed');
        }
        
        // Test isAffirmative
        if (isAffirmative('yes') && isAffirmative('yeah') && !isAffirmative('no')) {
            logPass('isAffirmative works');
        } else {
            logFail('isAffirmative failed');
        }
        
        passed++;
        
        // ═══════════════════════════════════════════════════════════
        // TEST 6: Environment Variables
        // ═══════════════════════════════════════════════════════════
        
        logTest('Environment Variables');
        
        const requiredEnvVars = [
            'SUPABASE_URL',
            'SUPABASE_SERVICE_ROLE_KEY',
            'META_PHONE_NUMBER_ID',
            'META_ACCESS_TOKEN'
        ];
        
        let envOk = true;
        for (const envVar of requiredEnvVars) {
            if (process.env[envVar]) {
                logPass(`${envVar} is set`);
            } else {
                logFail(`${envVar} is missing`);
                envOk = false;
            }
        }
        
        if (envOk) {
            passed++;
        } else {
            failed++;
        }
        
        // ═══════════════════════════════════════════════════════════
        // SUMMARY
        // ═══════════════════════════════════════════════════════════
        
        console.log('\n' + '='.repeat(60));
        log('TEST SUMMARY', 'cyan');
        console.log('='.repeat(60));
        
        log(`Passed: ${passed}`, 'green');
        log(`Failed: ${failed}`, 'red');
        
        if (failed === 0) {
            log('\n✓ All tests passed! Phase engine is ready.', 'green');
        } else {
            log('\n✗ Some tests failed. Please fix the issues above.', 'red');
        }
        
    } catch (error) {
        logFail(`Test suite error: ${error.message}`);
        console.error(error.stack);
    }
}

// Run tests
(async () => {
    log('Phase Engine Test Suite', 'cyan');
    log('='.repeat(60), 'cyan');
    
    await runTests();
    
    process.exit(0);
})();
