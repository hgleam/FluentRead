/** PLaMo 3 Translate requires PFML3 and a raw completion endpoint. */
import {canonicalLanguage} from '@sakutto/core';
import {createLocalServerTranslator} from '@sakutto/core/server';
import {isPlamoLocalModel, PLAMO_OLLAMA_MODEL} from '@/src/core/config/catalog/models';
import {services} from '@/src/core/config/catalog';
import {DEFAULT_OLLAMA_ENDPOINT} from '@/src/core/config/constants';
import {normalizeAiRequestTimeoutMs} from '@/src/core/config/aiRequestTimeout';
import {runtimeFetch} from '@/src/platform/http/runtime';
import {currentConfiguredModel} from '@/src/services/translation/templates';
import {getTranslationGlossaryTerms, getTranslationProviderLanguages, requireTranslationProviderConfig} from '@/src/services/translation/requestSnapshot';
import type {TranslationProviderRequest} from '@/src/services/translation/types';

export {isPlamoLocalModel, PLAMO_OLLAMA_MODEL};

export function plamoServerBaseUrl(endpoint: string): string {
    const url = new URL(endpoint);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
        throw new Error('PLaMo 本地服务地址无效');
    }
    const path = url.pathname.replace(/\/+$/u, '');
    if (!['', '/v1', '/v1/chat/completions', '/v1/completions'].includes(path)) {
        throw new Error('PLaMo 服务地址请填写本机 /v1/chat/completions 地址');
    }
    url.pathname = '/v1';
    return url.toString().replace(/\/$/u, '');
}

export default async function plamoLocalServer(message: TranslationProviderRequest): Promise<string | string[]> {
    const current = requireTranslationProviderConfig(message);
    const model = currentConfiguredModel(current, services.ollama, message.modelOverride);
    const {sourceLanguage, targetLanguage} = getTranslationProviderLanguages(message);
    const target = canonicalLanguage(targetLanguage);
    if (!target) throw new Error(`PLaMo は訳先言語 ${targetLanguage} に対応していません`);
    const source = sourceLanguage === 'auto' ? undefined : canonicalLanguage(sourceLanguage);
    if (sourceLanguage !== 'auto' && !source) throw new Error(`PLaMo は原文言語 ${sourceLanguage} に対応していません`);

    const endpoint = current.proxy[services.ollama]?.trim() || DEFAULT_OLLAMA_ENDPOINT;
    const baseUrl = plamoServerBaseUrl(endpoint);
    const translator = createLocalServerTranslator({
        baseUrl,
        model,
        apiKey: current.token[services.ollama] || '',
        timeoutMs: message.requestTimeoutMs ?? normalizeAiRequestTimeoutMs(current.aiRequestTimeoutMs),
        allowRemote: false,
        parallel: 1,
    }, {tgt: target}, runtimeFetch);

    const translateOne = (text: string) => translator.translateText(text, {
        src: source || undefined,
        tgt: target,
        context: message.pageContext,
        glossary: getTranslationGlossaryTerms(current, text),
        signal: message.abortSignal,
    });
    if (typeof message.origin === 'string') return translateOne(message.origin);
    const translations: string[] = [];
    for (const text of message.origin) translations.push(await translateOne(text));
    return translations;
}
