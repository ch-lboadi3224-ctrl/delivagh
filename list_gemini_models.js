// List all available Gemini models
const GEMINI_API_KEY = 'AIzaSyCHtR3a_n8d7ms0O-kpQkpuDW2nRWV8xFU';

async function listModels() {
    console.log('Fetching available Gemini models...\n');
    
    try {
        const response = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models?key=${GEMINI_API_KEY}`
        );
        
        const data = await response.json();
        
        if (!response.ok) {
            console.error('❌ Error:', JSON.stringify(data, null, 2));
            return;
        }
        
        console.log('✅ Available models:\n');
        
        for (const model of data.models || []) {
            const supportsGenerate = model.supportedGenerationMethods?.includes('generateContent');
            const status = supportsGenerate ? '✅' : '❌';
            console.log(`${status} ${model.name}`);
            if (supportsGenerate) {
                console.log(`   Display: ${model.displayName}`);
                console.log(`   Description: ${model.description}`);
                console.log('');
            }
        }
    } catch (error) {
        console.error('❌ Exception:', error.message);
    }
}

listModels();
