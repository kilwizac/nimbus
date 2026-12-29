<script lang="ts">
  let { width }: { width: number } = $props()
</script>

<span style:width="{width}px" role="img" aria-label="Nimbus"></span>

<style>
  span {
    display: block;
    flex-shrink: 0;
    aspect-ratio: 1895 / 407;
    background: currentColor;
    mask: url('../../../brand/wordmark/nimbus-wordmark-white.svg') center / contain no-repeat;
  }
</style>
