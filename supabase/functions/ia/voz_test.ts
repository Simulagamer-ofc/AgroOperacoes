import assert from 'node:assert/strict';
import {audioDaInteracao, infoWav, MAX_FALA, pcmParaWav, reamostrarWav, textoParaFala, usoDaInteracao} from './voz.ts';

Deno.test('voz: tira a marcação, os links e os símbolos; listas e títulos viram frases', () => {
  const t = textoParaFala('## Semeadura\n**Época:** maio a junho\n- Densidade 50 kg/ha\n- ✔ Profundidade de 3 cm\nVeja https://www.embrapa.br/x 📦');
  assert.equal(t, 'Semeadura. Época: maio a junho. Densidade 50 quilos por hectare. Profundidade de 3 centímetros. Veja.');
});

Deno.test('voz: datas dd/mm, unidades e símbolos como a gente fala', () => {
  assert.equal(textoParaFala('Choveu 25 mm em 01/12 e 18mm em 28/11/2026.'), 'Choveu 25 milímetros em primeiro de dezembro e 18 milímetros em 28 de novembro de 2026.');
  assert.equal(textoParaFala('Média de 62,5 sc/ha · 40 plantas/m² · vento 12 km/h · 28 °C'), 'Média de 62,5 sacas por hectare, 40 plantas por metro quadrado, vento 12 quilômetros por hora, 28 graus.');
  assert.equal(textoParaFala('Junho → semear; Soja × buva; custo R$ 1.250,00/ha'), 'Junho: semear; Soja por buva; custo 1.250,00 reais por hectare.');
  assert.equal(textoParaFala('Talhão 3 com 90,5 ha e 2,4-D na safra 2026/27'), 'Talhão 3 com 90,5 hectares e 2,4-D na safra 2026/27.');
  assert.equal(textoParaFala('HRAC grupo 2 (ex.: imazetapir)'), 'HRAC grupo 2 (por exemplo, imazetapir).');
});

Deno.test('voz: corta no tamanho máximo e vazio fica vazio', () => {
  assert.equal(textoParaFala(''), '');
  assert.equal(textoParaFala('**  **\n- '), '');
  assert.ok(textoParaFala('palavra '.repeat(600)).length <= MAX_FALA);
});

Deno.test('voz: acha o áudio e os tokens na resposta das interações', () => {
  const j = {steps: [{type: 'user_input'}, {type: 'model_output', content: [{type: 'text', text: 'x'}, {type: 'audio', data: 'AAAA', mime_type: 'audio/wav'}]}], usage: {total_input_tokens: 40, total_output_tokens: 750}};
  assert.deepEqual(audioDaInteracao(j), {dados: 'AAAA', mime: 'audio/wav'});
  assert.deepEqual(usoDaInteracao(j), {entrada: 40, saida: 750});
  assert.equal(audioDaInteracao({steps: [{type: 'model_output', content: [{type: 'text'}]}]}), null);
  assert.deepEqual(usoDaInteracao({}), {entrada: 0, saida: 0});
});

Deno.test('voz: PCM vira WAV e o cabeçalho é lido de volta', () => {
  const w = pcmParaWav(new Uint8Array(32000), 16000);
  assert.deepEqual(infoWav(w), {canais: 1, taxa: 16000, bits: 16, segundos: 1});
  assert.equal(infoWav(new Uint8Array(100)), null);
});

Deno.test('voz: 24 kHz → 16 kHz (mesma duração, onda preservada)', () => {
  const n = 24000, pcm = new Uint8Array(n * 2), v = new DataView(pcm.buffer);
  for (let i = 0; i < n; i++) v.setInt16(i * 2, Math.round(10000 * Math.sin(2 * Math.PI * 440 * i / 24000)), true);
  const w = reamostrarWav(pcmParaWav(pcm, 24000), 16000);
  assert.deepEqual(infoWav(w), {canais: 1, taxa: 16000, bits: 16, segundos: 1});
  const o = new DataView(w.buffer, 44); let pico = 0; for (let i = 0; i < 16000; i++) pico = Math.max(pico, Math.abs(o.getInt16(i * 2, true)));
  assert.ok(pico > 9500 && pico <= 10000);
  const ja = pcmParaWav(new Uint8Array(3200), 16000);
  assert.deepEqual(infoWav(reamostrarWav(ja, 16000)), infoWav(ja));
});
