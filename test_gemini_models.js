// Test different Gemini models to find what's available
const GEMINI_API_KEY = 'AIzaSyCHtR3a_n8d7ms0O-kpQkpuDW2nRWV8xFU';

const modelsToTry = [
    'gemini-pro',
    'gemini-1.5-pro',
    'gemini-1.5-flash',
    'gemini-1.5-flash-latest',
    'gemini-1.0-pro'
];

async function testModel(modelName) {
    console.log(`\nTesting: ${modelName}`);
    
    try {
        const response = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${GEMINI_API_KEY}`,
            {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    contents: [{
                        parts: [{
                            text: 'Say hello'
                        }]
                    }]
                })
            }
        );
        
        const data = await response.json();
        
        if (response.ok) {
            console.log(`✅ ${modelName} WORKS!`);
            console.log('Response:', data.candidates[0].content.parts[0].text);
            return modelName;
        } else {
            console.log(`❌ ${modelName} failed:`, data.error.message);
        }
    } catch (error) {
        console.log(`❌ ${modelName} exception:`, error.message);
    }
    
    return null;
}

async function findWorkingModel() {
    console.log('Testing Gemini models...\n');
    
    for (const model of modelsToTry) {
        const working = await testModel(model);
        if (working) {
            console.log(`\n🎉 Found working model: ${working}`);
            return;
        }
    }
    
    console.log('\n❌ No working models found');
}

findWorkingModel();
