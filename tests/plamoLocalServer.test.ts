import {afterEach, describe, expect, it, vi} from 'vitest';
vi.mock('@/src/services/config/store', () => ({config: {}}));
vi.mock('webextension-polyfill', () => ({default: {runtime: {id: 'test', getURL: (path: string) => path}}}));
import {models, services, servicesType} from '@/src/core/config/catalog';
import {setRuntimeFetch} from '@/src/platform/http/runtime';
import plamoLocalServer, {isPlamoLocalModel, plamoServerBaseUrl, PLAMO_OLLAMA_MODEL} from '@/src/providers/translation/plamo-local-server';
import {translationProviderRegistry} from '@/src/providers/translation/registry';
import {withProviderSnapshot} from './helpers/providerSnapshot';

afterEach(() => setRuntimeFetch());

const request = (origin: string | string[], overrides: Record<string, unknown> = {}) => withProviderSnapshot({origin, ...overrides}, {
    service: services.ollama,
    from: 'en',
    to: 'ja',
    model: {[services.ollama]: PLAMO_OLLAMA_MODEL},
    proxy: {[services.ollama]: 'http://127.0.0.1:18080/v1/chat/completions'},
});

describe('PLaMo local server routing', () => {
    it('selects PFML3 only for PLaMo and offers the model in Ollama settings', () => {
        expect(models.get(services.ollama)).toContain(PLAMO_OLLAMA_MODEL);
        expect(isPlamoLocalModel(PLAMO_OLLAMA_MODEL)).toBe(true);
        expect(isPlamoLocalModel('plamo-3-translate:latest')).toBe(true);
        expect(isPlamoLocalModel('gemma3:4b')).toBe(false);
        expect(isPlamoLocalModel('plamo-3-translate-0.8b-other')).toBe(false);
        expect(servicesType.isUseAIContext(services.ollama, PLAMO_OLLAMA_MODEL)).toBe(false);
        expect(servicesType.isUseAIContext(services.ollama, 'gemma3:4b')).toBe(true);
    });

    it('converts the existing chat endpoint to the raw completion base and rejects other paths', () => {
        expect(plamoServerBaseUrl('http://127.0.0.1:18080/v1/chat/completions')).toBe('http://127.0.0.1:18080/v1');
        expect(plamoServerBaseUrl('http://127.0.0.1:18080/v1/completions')).toBe('http://127.0.0.1:18080/v1');
        expect(plamoServerBaseUrl('http://127.0.0.1:18080')).toBe('http://127.0.0.1:18080/v1');
        expect(() => plamoServerBaseUrl('http://127.0.0.1:18080/api/chat')).toThrow();
        expect(() => plamoServerBaseUrl('http://user:pass@127.0.0.1:18080/v1')).toThrow();
    });

    it('sends PFML3 to /v1/completions and returns the model translation', async () => {
        const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
            expect(String(input)).toBe('http://127.0.0.1:18080/v1/completions');
            const body = JSON.parse(String(init?.body));
            expect(body.model).toBe(PLAMO_OLLAMA_MODEL);
            expect(body.prompt).toContain('<|plamo:tag|>');
            expect(body.prompt).toContain('Hello');
            return new Response(JSON.stringify({choices: [{text: 'こんにちは', finish_reason: 'stop'}]}), {
                headers: {'content-type': 'application/json'},
            });
        });
        setRuntimeFetch(fetchMock);
        expect(await translationProviderRegistry[services.ollama](request('Hello'))).toBe('こんにちは');
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('preserves array order and rejects unsupported languages before contacting the server', async () => {
        const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
            const prompt = JSON.parse(String(init?.body)).prompt as string;
            return new Response(JSON.stringify({choices: [{text: prompt.includes('First') ? '最初' : '次', finish_reason: 'stop'}]}));
        });
        setRuntimeFetch(fetchMock);
        expect(await plamoLocalServer(request(['First', 'Second']))).toEqual(['最初', '次']);
        await expect(plamoLocalServer(request('Hello', {targetLanguage: 'gd'}))).rejects.toThrow('対応していません');
        await expect(plamoLocalServer(request('Hello', {sourceLanguage: 'gd'}))).rejects.toThrow('対応していません');
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('stops a batch after the first failed segment without posting queued text', async () => {
        const fetchMock = vi.fn(async () => new Response(JSON.stringify({error: {message: 'server unavailable'}}), {status: 500}));
        setRuntimeFetch(fetchMock);
        await expect(plamoLocalServer(request(['First', 'Second']))).rejects.toThrow();
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('uses the default Ollama address and automatic source language', async () => {
        const urls: string[] = [];
        setRuntimeFetch(async (input, init) => {
            urls.push(String(input));
            if (String(input).endsWith('/api/version')) return new Response('{}', {status: 404});
            const prompt = JSON.parse(String(init?.body)).prompt as string;
            expect(prompt).not.toContain('<|plamo:val|>en');
            return new Response(JSON.stringify({choices: [{text: 'こんにちは', finish_reason: 'stop'}]}));
        });
        const message = withProviderSnapshot({origin: 'Hello', sourceLanguage: 'auto', requestTimeoutMs: 20_000}, {
            service: services.ollama, from: 'auto', to: 'ja', model: {[services.ollama]: PLAMO_OLLAMA_MODEL},
        });
        expect(await plamoLocalServer(message)).toBe('こんにちは');
        expect(urls).toEqual(['http://127.0.0.1:11434/api/version', 'http://127.0.0.1:11434/v1/completions']);
    });

    it('blocks a non-loopback endpoint', async () => {
        await expect(plamoLocalServer(withProviderSnapshot({origin: 'Hello'}, {
            service: services.ollama, from: 'en', to: 'ja', model: {[services.ollama]: PLAMO_OLLAMA_MODEL},
            proxy: {[services.ollama]: 'https://example.com/v1/chat/completions'},
        }))).rejects.toThrow('not on this machine');
    });
});
