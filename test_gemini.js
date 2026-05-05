// Quick test script to verify Gemini API access
const GEMINI_API_KEY = 'AIzaSyCHtR3a_n8d7ms0O-kpQkpuDW2nRWV8xFU';

async function testGemini() {
    console.log('Testing Gemini 2.0 Flash...');
    
    try {
        const response = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${GEMINI_API_KEY}`,
            {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    contents: [{
                        parts: [{
                            text: 'Say hello in one word'
                        }]
                    }]
                })
            }
        );
        
        const data = await response.json();
        
        if (!response.ok) {
            console.error('❌ Error:', JSON.stringify(data, null, 2));
            return;
        }
        
        console.log('✅ Success!');
        console.log('Response:', data.candidates[0].content.parts[0].text);
    } catch (error) {
        console.error('❌ Exception:', error.message);
    }
}

testGemini();
