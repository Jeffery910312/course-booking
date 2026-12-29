<script setup lang="ts">
import { ref } from 'vue'
import Modal from './Modal.vue'
import { finishReauth, reauth } from '../lib/state'

const password = ref('')
function resolve(submit: boolean) {
  const value = submit ? password.value : null
  password.value = ''
  finishReauth(value)
}
</script>

<template>
  <Modal v-if="reauth" title="再次驗證管理員身分" @close="resolve(false)">
    <p>請輸入管理員密碼，授權這一次操作。</p>
    <p v-if="reauth.message" class="message error" role="alert">{{ reauth.message }}</p>
    <form class="stack" @submit.prevent="resolve(true)">
      <label>管理員密碼<input v-model="password" type="password" maxlength="256" required autofocus autocomplete="current-password" /></label>
      <div class="actions end"><button type="button" class="secondary" @click="resolve(false)">返回</button><button type="submit" class="primary">驗證並送出</button></div>
    </form>
  </Modal>
</template>
